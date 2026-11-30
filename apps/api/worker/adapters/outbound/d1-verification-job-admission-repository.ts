import {
    AdmitVerificationJobInput,
    JobAdmissionResult,
    VerificationJobAdmissionRepository,
} from '@/application/ports/verification-job-admission-repository.ts'
import { Database } from '@/database/connection.ts'
import { SQL, sql } from 'drizzle-orm'
import { toVerificationJob, VerificationJobRow } from '@/adapters/outbound/verification-job-row.ts'
import { CreditReservationRow } from '@/adapters/outbound/credit-reservation-row.ts'
import { IdempotencyKeyRow } from '@/adapters/outbound/idempotency-key-row.ts'
import { z } from 'zod'

const nonBlankString = z.string().refine(arg => arg.trim().length > 0, {
    error: 'must be nonblank',
})

const admitInputSchema = z.object({
    id: nonBlankString,
    userId: nonBlankString,
    totalCount: z.int().positive(),
    inputObjectKey: nonBlankString.optional(),
    idempotencyKey: nonBlankString,
    requestHash: nonBlankString,
})

type AdmissionStateRow = { insufficient_funds: number } & (
    | ({ request_hash: string } & VerificationJobRow)
    | ({ request_hash: null } & { [Column in keyof VerificationJobRow]: null })
)

const IDEMPOTENCY_SCOPE = 'verification_job.create'

function availableCredits(userId: string): SQL<number> {
    // language=SQLite
    return sql<number>`(
    select coalesce(sum(delta), 0)
    from credit_ledger
    where user_id = ${userId}) -
        (select coalesce(sum(amount), 0)
        from credit_reservations
        where user_id = ${userId}
      and state = 'reserved')`
}

function selectAdmissionState({
    userId,
    totalCount,
    idempotencyKey,
}: AdmitVerificationJobInput): SQL<AdmissionStateRow> {
    // language=SQLite
    return sql<AdmissionStateRow>`
                select ${availableCredits(userId)} <
                       ${totalCount} as insufficient_funds,
                       k.request_hash,
                       j.*
                from (select 1) as one
                         left join idempotency_keys as k
                                   on k.user_id = ${userId}
                                       and k.scope = ${IDEMPOTENCY_SCOPE}
                                       and k.key = ${idempotencyKey}
                         left join verification_jobs as j
                                   on j.user_id = k.user_id and j.id = k.resource_id`
}

function reserveCredits({
    id,
    userId,
    totalCount,
    idempotencyKey,
}: AdmitVerificationJobInput): SQL<CreditReservationRow> {
    // language=SQLite
    return sql<CreditReservationRow>`
                insert into credit_reservations (user_id, operation_id, amount, state)
                select ${userId}, ${id}, ${totalCount}, 'reserved'
                where ${availableCredits(userId)} >= ${totalCount}
                  and not exists (select 1
                                  from idempotency_keys
                                  where user_id = ${userId}
                                    and scope = ${IDEMPOTENCY_SCOPE}
                                    and key = ${idempotencyKey})
                on conflict (user_id, operation_id) do nothing
                returning *`
}

function insertVerificationJobIfReserved({
    id,
    userId,
    inputObjectKey,
    totalCount,
}: AdmitVerificationJobInput): SQL<VerificationJobRow> {
    // language=SQLite
    return sql<VerificationJobRow>`
                insert into verification_jobs (id, user_id, status, input_object_key, total_count)
                select ${id}, ${userId}, 'pending', ${inputObjectKey ?? null}, ${totalCount}
                where changes() = true
                returning *`
}

function insertIdempotencyKeyIfJobInserted({
    id,
    userId,
    idempotencyKey,
    requestHash,
}: AdmitVerificationJobInput): SQL<IdempotencyKeyRow> {
    // language=SQLite
    return sql<IdempotencyKeyRow>`
                insert into idempotency_keys (user_id, scope, key, request_hash, resource_id)
                select ${userId}, ${IDEMPOTENCY_SCOPE}, ${idempotencyKey}, ${requestHash}, ${id}
                where changes() = true
                returning *`
}

function resolveRejectedAdmission(
    state: AdmissionStateRow,
    { requestHash, totalCount, inputObjectKey }: AdmitVerificationJobInput,
): JobAdmissionResult {
    if (state.request_hash === null) {
        return state.insufficient_funds ? { kind: 'insufficient-funds' } : { kind: 'conflict' }
    }

    if (
        state.request_hash !== requestHash ||
        state.total_count !== totalCount ||
        state.input_object_key !== (inputObjectKey ?? null)
    ) {
        return { kind: 'conflict' }
    }

    return { kind: 'replay', job: toVerificationJob(state) }
}

export class D1VerificationJobAdmissionRepository implements VerificationJobAdmissionRepository {
    constructor(private readonly database: Database) {}

    async admit(input: AdmitVerificationJobInput): Promise<JobAdmissionResult> {
        const parsedInput = admitInputSchema.parse(input)

        const [
            {
                results: [state],
            },
            ,
            {
                results: [verificationJobRow],
            },
        ] = await this.database.batchSql([
            selectAdmissionState(parsedInput),
            reserveCredits(parsedInput),
            insertVerificationJobIfReserved(parsedInput),
            insertIdempotencyKeyIfJobInserted(parsedInput),
        ])

        const admitted = verificationJobRow !== undefined

        if (admitted) {
            return { kind: 'admitted', job: toVerificationJob(verificationJobRow) }
        }

        if (state === undefined) {
            throw new Error('Admission state query returned no row')
        }

        return resolveRejectedAdmission(state, parsedInput)
    }
}
