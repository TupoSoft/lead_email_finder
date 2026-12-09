import { beforeEach, describe, expect, it, vi } from 'vitest'
import { D1VerificationJobAdmissionRepository } from '@/adapters/outbound/d1-verification-job-admission-repository.ts'
import {
    CreateVerificationJob,
    CreateVerificationJobExecuteInput,
} from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { CreateVerificationJobInputInvalidError } from '@/application/use-cases/create-verification-job/create-verification-job-input-invalid-error.ts'
import { randomUUID } from 'node:crypto'
import { InsufficientFundsError } from '@/application/use-cases/create-verification-job/insufficient-funds-error.ts'
import { IdempotencyConflictError } from '@/application/use-cases/create-verification-job/idempotency-conflict-error.ts'

describe(CreateVerificationJob.name, () => {
    const jobId = '5cb2c3dd-6a30-45e2-8d2e-035556192e74'
    const admit = vi.fn<D1VerificationJobAdmissionRepository['admit']>()
    const generateJobId = vi.fn(randomUUID).mockReturnValue(jobId)
    const createVerificationJob = new CreateVerificationJob({ admit }, generateJobId)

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
                id: jobId,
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

        expect(result).toEqual({ jobId })
    })

    it('should reject when the email list is empty', async () => {
        await expect(createVerificationJob.execute(inputWithEmails([]))).rejects.toThrow(
            CreateVerificationJobInputInvalidError,
        )
    })

    it('should reject when the email count exceeds the limit', async () => {
        await expect(
            createVerificationJob.execute(inputWithEmails(Array<string>(1_001).fill('hello@example.com'))),
        ).rejects.toThrow(CreateVerificationJobInputInvalidError)
    })

    it('should return job ID when email count equals limit', async () => {
        const input = inputWithEmails(Array<string>(1_000).fill('hello@example.com'))
        mockAdmission(input)

        const result = await createVerificationJob.execute(input)

        expect(result).toEqual({ jobId })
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
                id: jobId,
            }),
        )
    })

    it('should reject when insufficient funds', async () => {
        admit.mockResolvedValue({ kind: 'insufficient-funds' })
        await expect(createVerificationJob.execute(inputWithEmails(['hello@example.com']))).rejects.toThrow(
            InsufficientFundsError,
        )
    })

    it('should reject when there is idempotency conflict', async () => {
        admit.mockResolvedValue({ kind: 'conflict' })
        await expect(createVerificationJob.execute(inputWithEmails(['hello@example.com']))).rejects.toThrow(
            IdempotencyConflictError,
        )
    })

    it('should propagate unexpected error from repository', async () => {
        admit.mockRejectedValue(new Error('Unexpected error'))
        await expect(createVerificationJob.execute(inputWithEmails(['hello@example.com']))).rejects.toThrow(
            new Error('Unexpected error'),
        )
    })
})
