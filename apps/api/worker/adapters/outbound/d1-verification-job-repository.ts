import {
    CreateVerificationJobInput,
    GetVerificationJobInput,
    VerificationJobRepository,
} from '@/application/ports/verification-job-repository.ts'
import { VerificationJob, VerificationJobStatus } from '@/domain/entities/verification-job.ts'
import { Database } from '@/database/connection.ts'
import { sql } from 'drizzle-orm'
import { DatabaseOperationError } from '@/database/database-operation-error.ts'

export interface VerificationJobRow {
    id: string
    user_id: string
    status: VerificationJobStatus
    total_count: number
    processed_count: number
    billable_count: number
    input_object_key: string | null
    created_at: number
    updated_at: number
}

export class D1VerificationJobRepository implements VerificationJobRepository {
    constructor(private readonly database: Database) {}

    private static toVerificationJob(row: VerificationJobRow): VerificationJob {
        return {
            id: row.id,
            userId: row.user_id,
            status: row.status,
            totalCount: row.total_count,
            processedCount: row.processed_count,
            billableCount: row.billable_count,
            inputObjectKey: row.input_object_key,
            createdAt: new Date(row.created_at),
            updatedAt: new Date(row.updated_at),
        }
    }

    async create(input: CreateVerificationJobInput): Promise<VerificationJob> {
        if (!Number.isSafeInteger(input.totalCount) || input.totalCount < 0) {
            throw new Error('The totalCount must be a nonnegative safe integer')
        }

        const verificationJobRow = await this.insertVerificationJob(input)

        if (verificationJobRow === undefined) {
            throw new Error('Failed to create verification job')
        }

        return D1VerificationJobRepository.toVerificationJob(verificationJobRow)
    }

    private async insertVerificationJob({
        id,
        userId,
        totalCount,
        inputObjectKey,
    }: CreateVerificationJobInput): Promise<VerificationJobRow | undefined> {
        try {
            return await this.database
                .get<VerificationJobRow>(sql`insert into verification_jobs (id, user_id, status, total_count, input_object_key)
                                         values (${id}, ${userId}, 'pending', ${totalCount},
                                                 ${inputObjectKey ?? null})
                                         returning *
            `)
        } catch (cause: unknown) {
            throw new DatabaseOperationError('verification_job.create', cause)
        }
    }

    async getById({ jobId, userId }: GetVerificationJobInput): Promise<VerificationJob | null> {
        const verificationJobRow = await this.database.get<VerificationJobRow>(
            sql`select * from verification_jobs where id = ${jobId} and user_id = ${userId}`,
        )

        return verificationJobRow ? D1VerificationJobRepository.toVerificationJob(verificationJobRow) : null
    }
}
