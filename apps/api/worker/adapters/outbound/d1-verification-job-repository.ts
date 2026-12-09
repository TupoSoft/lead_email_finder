import {
    VerificationJobRepositoryCreateInput,
    GetVerificationJobInput,
    VerificationJobRepository,
} from '@/application/ports/verification-job-repository.ts'
import { VerificationJob } from '@/domain/entities/verification-job.ts'
import { Database } from '@/database/connection.ts'
import { sql } from 'drizzle-orm'
import { DatabaseOperationError } from '@/database/database-operation-error.ts'
import { z } from 'zod'
import { toVerificationJob, VerificationJobRow } from '@/adapters/outbound/verification-job-row.ts'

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

export class D1VerificationJobRepository implements VerificationJobRepository {
    constructor(private readonly database: Database) {}

    async create(input: VerificationJobRepositoryCreateInput): Promise<VerificationJob> {
        const parsedInput = createInputSchema.parse(input)

        const verificationJobRow = await this.insertVerificationJob(parsedInput)

        if (verificationJobRow === undefined) {
            throw new Error('Failed to create verification job')
        }

        return toVerificationJob(verificationJobRow)
    }

    private async insertVerificationJob({
        id,
        userId,
        totalCount,
        inputObjectKey,
    }: VerificationJobRepositoryCreateInput): Promise<VerificationJobRow | undefined> {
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

        return verificationJobRow ? toVerificationJob(verificationJobRow) : null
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
