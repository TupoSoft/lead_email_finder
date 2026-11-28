import {
    CreateVerificationJobInput,
    GetVerificationJobInput,
    VerificationJobRepository,
} from '@/application/ports/verification-job-repository.ts'
import { VerificationJob, VerificationJobStatus } from '@/domain/entities/verification-job.ts'
import { Database } from '@/database/connection.ts'
import { sql } from 'drizzle-orm'
import { DatabaseOperationError } from '@/database/database-operation-error.ts'
import { z } from 'zod'

const nonBlankId = z.string().refine(arg => arg.trim().length > 0, {
    error: 'ID must be nonblank',
})

const createInputSchema = z.object({
    id: nonBlankId,
    userId: nonBlankId,
    totalCount: z.int().nonnegative(),
    inputObjectKey: z.string().optional(),
})

const getByIdSchema = z.object({
    jobId: nonBlankId,
    userId: nonBlankId,
})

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
        const parsedInput = createInputSchema.parse(input)

        const verificationJobRow = await this.insertVerificationJob(parsedInput)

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

    async getById(input: GetVerificationJobInput): Promise<VerificationJob | null> {
        const parsedInput = getByIdSchema.parse(input)

        const verificationJobRow = await this.getVerificationJob(parsedInput)

        return verificationJobRow ? D1VerificationJobRepository.toVerificationJob(verificationJobRow) : null
    }

    private async getVerificationJob(input: GetVerificationJobInput): Promise<VerificationJobRow | undefined> {
        try {
            return await this.database.get<VerificationJobRow>(
                sql`select * from verification_jobs where id = ${input.jobId} and user_id = ${input.userId}`,
            )
        } catch (cause: unknown) {
            throw new DatabaseOperationError('verification_job.read', cause)
        }
    }
}
