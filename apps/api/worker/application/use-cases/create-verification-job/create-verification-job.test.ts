import { beforeEach, describe, expect, it, vi } from 'vitest'
import { D1VerificationJobAdmissionRepository } from '@/adapters/outbound/d1-verification-job-admission-repository.ts'
import {
    CreateVerificationJob,
    CreateVerificationJobExecuteInput,
} from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { CreateVerificationJobInputInvalidError } from '@/application/use-cases/create-verification-job/create-verification-job-input-invalid-error.ts'

describe(CreateVerificationJob.name, () => {
    const admit = vi.fn<D1VerificationJobAdmissionRepository['admit']>()
    const createVerificationJob = new CreateVerificationJob({ admit })

    beforeEach(() => {
        admit.mockReset()
    })

    function inputWithEmails(emails: string[]): CreateVerificationJobExecuteInput {
        return {
            emails,
            userId: 'user-1',
            idempotencyKey: 'idempotency-key',
        }
    }

    function mockAdmission({ emails, userId }: CreateVerificationJobExecuteInput): void {
        const now = new Date()

        admit.mockResolvedValueOnce({
            kind: 'admitted',
            job: {
                id: 'uuid',
                userId,
                status: 'pending',
                totalCount: emails.length,
                processedCount: 0,
                billableCount: 0,
                inputObjectKey: null,
                createdAt: now,
                updatedAt: now,
            },
        })
    }

    it('should return a job ID when the email list is valid', async () => {
        const input = inputWithEmails(['hello@example.com'])
        mockAdmission(input)

        const result = await createVerificationJob.execute(input)

        expect(result).toEqual({ jobId: 'uuid' })
    })

    it('should reject when the email list is empty', async () => {
        await expect(createVerificationJob.execute(inputWithEmails([]))).rejects.toThrow(
            CreateVerificationJobInputInvalidError,
        )
    })

    it('should reject when the email count exceeds the limit', async () => {
        await expect(inputWithEmails(Array<string>(1_001).fill('hello@example.com'))).rejects.toThrow(
            CreateVerificationJobInputInvalidError,
        )
    })

    it('should return job ID when email count equals limit', async () => {
        const input = inputWithEmails(Array<string>(1_000).fill('hello@example.com'))
        mockAdmission(input)

        const result = await createVerificationJob.execute(input)

        expect(result).toEqual({ jobId: 'uuid' })
    })

    it('should reject when there are invalid emails', async () => {
        await expect(
            createVerificationJob.execute(inputWithEmails(['ođe', 'se', 'ne', 'radi', 'hello@example.com'])),
        ).rejects.toThrow(CreateVerificationJobInputInvalidError)
    })

    it('should trim emails containing surrounding whitespace', async () => {
        const input = inputWithEmails(['   hello@example.com    '])
        mockAdmission(input)

        await createVerificationJob.execute(input)

        expect(admit).toHaveBeenCalledWith(
            expect.objectContaining({
                emails: ['hello@example.com'],
            }),
        )
    })

    it('should lowercase emails', async () => {
        const input = inputWithEmails(['   HELLO@EXAMPLE.COM    '])
        mockAdmission(input)

        await createVerificationJob.execute(input)

        expect(admit).toHaveBeenCalledWith(
            expect.objectContaining({
                emails: ['hello@example.com'],
            }),
        )
    })

    it('should return existing job ID instead of newly generated one', async () => {
        const input = inputWithEmails(['hello@example.com'])
        const now = new Date()

        admit.mockResolvedValueOnce({
            kind: 'replay',
            job: {
                id: 'uuid',
                userId: input.userId,
                status: 'pending',
                totalCount: input.emails.length,
                processedCount: 0,
                billableCount: 0,
                inputObjectKey: null,
                createdAt: now,
                updatedAt: now,
            },
        })

        await expect(createVerificationJob.execute(input)).resolves.toEqual({ jobId: 'uuid' })

        expect(admit).toHaveBeenCalledWith(
            expect.objectContaining({
                id: expect.not.stringContaining('uuid') as string,
            }),
        )
    })
})
