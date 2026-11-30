import {
    AdmitVerificationJobInput,
    JobAdmissionResult,
    VerificationJobAdmissionRepository,
} from '@/application/ports/verification-job-admission-repository.ts'
import { Database } from '@/database/connection.ts'
import { sql } from 'drizzle-orm'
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

export class D1VerificationJobAdmissionRepository implements VerificationJobAdmissionRepository {
    constructor(private readonly database: Database) {}

    async admit(input: AdmitVerificationJobInput): Promise<JobAdmissionResult> {
        const { id, userId, totalCount, idempotencyKey, inputObjectKey, requestHash } = admitInputSchema.parse(input)

        const [
            {
                results: [existing],
            },
            {
                results: [creditReservationRow],
            },
            {
                results: [verificationJobRow],
            },
            {
                results: [idempotencyKeyRow],
            },
        ] = await this.database.batchSql([
            // language=SQLite
            sql<AdmissionStateRow>`
                select (select coalesce(sum(delta), 0)
                        from credit_ledger
                        where user_id = ${userId}) -
                       (select coalesce(sum(amount), 0)
                        from credit_reservations
                        where user_id = ${userId}
                          and state = 'reserved') <
                       ${totalCount} as insufficient_funds,
                       k.request_hash,
                       j.*
                from (select 1) as one
                         left join idempotency_keys as k
                                   on k.user_id = ${userId}
                                       and k.scope = ${IDEMPOTENCY_SCOPE}
                                       and k.key = ${idempotencyKey}
                         left join verification_jobs as j
                                   on j.user_id = k.user_id and j.id = k.resource_id`,
            // language=SQLite
            sql<CreditReservationRow>`
                with ledger as (select coalesce(sum(delta), 0) as delta
                                from credit_ledger
                                where user_id = ${userId}),
                     reservations as (select coalesce(sum(amount), 0) as reserved
                                      from credit_reservations
                                      where user_id = ${userId}
                                        and state = 'reserved')
                insert
                into credit_reservations (user_id, operation_id, amount, state)
                select ${userId}, ${id}, ${totalCount}, 'reserved'
                from ledger
                         cross join reservations
                where ledger.delta - reservations.reserved >= ${totalCount}
                  and not exists (select 1
                                  from idempotency_keys
                                  where user_id = ${userId}
                                    and scope = ${IDEMPOTENCY_SCOPE}
                                    and key = ${idempotencyKey})
                on conflict (user_id, operation_id) do nothing
                returning *`,
            // language=SQLite
            sql<VerificationJobRow>`
                insert into verification_jobs (id, user_id, status, input_object_key, total_count)
                select ${id}, ${userId}, 'pending', ${inputObjectKey ?? null}, ${totalCount}
                where changes() = true
                returning *`,
            // language=SQLite
            sql<IdempotencyKeyRow>`
                insert into idempotency_keys (user_id, scope, key, request_hash, resource_id)
                select ${userId}, ${IDEMPOTENCY_SCOPE}, ${idempotencyKey}, ${requestHash}, ${id}
                where changes() = true
                returning *`,
        ])

        const admitted =
            creditReservationRow !== undefined && verificationJobRow !== undefined && idempotencyKeyRow !== undefined

        if (admitted) {
            return { kind: 'admitted', job: toVerificationJob(verificationJobRow) }
        }

        if (existing === undefined) {
            throw new Error('Admission state query returned no row')
        }

        if (existing.request_hash === null) {
            return existing.insufficient_funds ? { kind: 'insufficient-funds' } : { kind: 'conflict' }
        }

        if (
            existing.request_hash !== requestHash ||
            existing.total_count !== totalCount ||
            existing.input_object_key !== (inputObjectKey ?? null)
        ) {
            return { kind: 'conflict' }
        }

        return { kind: 'replay', job: toVerificationJob(existing) }
    }
}
