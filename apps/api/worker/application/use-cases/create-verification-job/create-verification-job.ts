import { z } from 'zod'
import { VerificationJobAdmissionRepository } from '@/application/ports/verification-job-admission-repository.ts'
import { createHash, randomUUID } from 'node:crypto'
import { CreateVerificationJobInputInvalidError } from '@/application/use-cases/create-verification-job/create-verification-job-input-invalid-error.ts'
import { nonBlankEmail, nonBlank } from '@/shared/validation/non-blank.ts'
import { InsufficientFundsError } from '@/application/use-cases/create-verification-job/insufficient-funds-error.ts'
import { IdempotencyConflictError } from '@/application/use-cases/create-verification-job/idempotency-conflict-error.ts'
import { MAX_INLINE_EMAILS } from '@/shared/policies/verification-job-limits.ts'

export interface CreateVerificationJobExecuteOutput {
    jobId: string
}

const inputSchema = z.strictObject({
    userId: nonBlank,
    emails: z.array(nonBlankEmail).min(1).max(MAX_INLINE_EMAILS),
    idempotencyKey: nonBlank,
})

export type CreateVerificationJobExecuteInput = z.infer<typeof inputSchema>

export class CreateVerificationJob {
    constructor(
        private readonly verificationJobAdmissionRepository: VerificationJobAdmissionRepository,
        private readonly generateJobId: () => string = randomUUID,
    ) {}

    async execute(input: CreateVerificationJobExecuteInput): Promise<CreateVerificationJobExecuteOutput> {
        const parsedInput = inputSchema.safeParse(input)

        if (!parsedInput.success) {
            const message = z.prettifyError(parsedInput.error)

            throw new CreateVerificationJobInputInvalidError(message)
        }

        const {
            data: { emails, idempotencyKey, userId },
        } = parsedInput

        const jobId = this.generateJobId()
        const requestHash = createHash('sha256').update(JSON.stringify({ emails })).digest('hex')

        const verificationJobAdmissionResult = await this.verificationJobAdmissionRepository.admit({
            id: jobId,
            emails,
            idempotencyKey,
            userId,
            requestHash,
        })

        switch (verificationJobAdmissionResult.kind) {
            case 'admitted':
            case 'replay': {
                const {
                    job: { id: jobId },
                } = verificationJobAdmissionResult

                return {
                    jobId,
                }
            }
            case 'conflict':
                throw new IdempotencyConflictError()
            case 'insufficient-funds':
                throw new InsufficientFundsError()
        }
    }
}
