import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
    CreateVerificationJob,
    CreateVerificationJobExecuteInput,
} from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { CreateVerificationJobInputInvalidError } from '@/application/use-cases/create-verification-job/create-verification-job-input-invalid-error.ts'
import { randomUUID } from 'node:crypto'
import { InsufficientFundsError } from '@/application/use-cases/create-verification-job/insufficient-funds-error.ts'
import { IdempotencyConflictError } from '@/application/use-cases/create-verification-job/idempotency-conflict-error.ts'
import { VerificationJobAdmissionRepository } from '@/application/ports/verification-job-admission-repository.ts'

describe(CreateVerificationJob.name, () => {
    const jobId = '5cb2c3dd-6a30-45e2-8d2e-035556192e74'
    const admit = vi.fn<VerificationJobAdmissionRepository['admit']>()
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
        await expect(createVerificationJob.execute(input)).resolves.toEqual({ jobId })
    })

    it('should pass all expected arguments to repository', async () => {
        const input = inputWithEmails(['hello@example.com'])

        mockAdmission(input)

        await expect(createVerificationJob.execute(input)).resolves.toEqual({ jobId })

        expect(admit).toHaveBeenCalledWith({
            id: jobId,
            userId: input.userId,
            emails: input.emails,
            idempotencyKey: input.idempotencyKey,
            requestHash: expect.any(String) as string,
        })
    })

    it('should reject when the email list is empty', async () => {
        await expect(createVerificationJob.execute(inputWithEmails([]))).rejects.toThrow(
            CreateVerificationJobInputInvalidError,
        )
    })

    it('should not invoke repository when the input is invalid', async () => {
        await expect(createVerificationJob.execute(inputWithEmails([]))).rejects.toThrow(
            CreateVerificationJobInputInvalidError,
        )

        expect(admit).not.toHaveBeenCalled()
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

    it('should lowercase the domain', async () => {
        const input = inputWithEmails(['   HELLO@EXAMPLE.COM    '])
        mockAdmission(input)

        await createVerificationJob.execute(input)

        expect(admit).toHaveBeenCalledWith(
            expect.objectContaining({
                emails: ['HELLO@example.com'],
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

    it('should produce identical hash for identical inputs', async () => {
        const input = inputWithEmails(['hello@example.com'])

        mockAdmission(input)
        mockAdmission(input)

        await createVerificationJob.execute(input)
        await createVerificationJob.execute(input)

        expect.assert(admit.mock.calls[0])
        expect.assert(admit.mock.calls[1])

        const [[firstAdmitInput], [secondAdmitInput]] = admit.mock.calls

        expect(firstAdmitInput.requestHash).toBe(secondAdmitInput.requestHash)
    })

    it('should not include job ID in request hash', async () => {
        const input = inputWithEmails(['hello@example.com'])

        generateJobId.mockReturnValueOnce(randomUUID())
        generateJobId.mockReturnValueOnce(randomUUID())

        mockAdmission(input)
        mockAdmission(input)

        await createVerificationJob.execute(input)
        await createVerificationJob.execute(input)

        expect.assert(admit.mock.calls[0])
        expect.assert(admit.mock.calls[1])

        const [[firstAdmitInput], [secondAdmitInput]] = admit.mock.calls

        expect(firstAdmitInput.id).not.toBe(secondAdmitInput.id)
        expect(firstAdmitInput.requestHash).toBe(secondAdmitInput.requestHash)
    })

    it('should produce different inputs for different hashes', async () => {
        const firstInput = inputWithEmails(['hello@example.com'])
        const secondInput = inputWithEmails(['HELLO@example.com'])

        mockAdmission(firstInput)
        mockAdmission(secondInput)

        await createVerificationJob.execute(firstInput)
        await createVerificationJob.execute(secondInput)

        expect.assert(admit.mock.calls[0])
        expect.assert(admit.mock.calls[1])

        const [[firstAdmitInput], [secondAdmitInput]] = admit.mock.calls

        expect(firstAdmitInput.requestHash).not.toBe(secondAdmitInput.requestHash)
    })

    it('should produce identical hash for identical emails after normalization', async () => {
        const firstInput = inputWithEmails(['hello@example.com'])
        const secondInput = inputWithEmails(['hello@EXAMPLE.COM'])

        mockAdmission(firstInput)
        mockAdmission(secondInput)

        await createVerificationJob.execute(firstInput)
        await createVerificationJob.execute(secondInput)

        expect.assert(admit.mock.calls[0])
        expect.assert(admit.mock.calls[1])

        const [[firstAdmitInput], [secondAdmitInput]] = admit.mock.calls

        expect(firstAdmitInput.requestHash).toBe(secondAdmitInput.requestHash)
    })

    it('should produce different hashes for different email ordering', async () => {
        const firstInput = inputWithEmails(['hello@example.com', 'danilo@example.com'])
        const secondInput = inputWithEmails(['danilo@example.com', 'hello@example.com'])

        mockAdmission(firstInput)
        mockAdmission(secondInput)

        await createVerificationJob.execute(firstInput)
        await createVerificationJob.execute(secondInput)

        expect.assert(admit.mock.calls[0])
        expect.assert(admit.mock.calls[1])

        const [[firstAdmitInput], [secondAdmitInput]] = admit.mock.calls

        expect(firstAdmitInput.requestHash).not.toBe(secondAdmitInput.requestHash)
    })
})
