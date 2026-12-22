import { beforeEach, describe, vi, test, expect } from 'vitest'
import type { CreateVerificationJob } from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { Hono } from 'hono'
import type { WorkerEnvironment } from '@/environment.ts'
import verificationJobRoutes from '@/adapters/inbound/http/routes/verification-job-routes.ts'
import { InsufficientFundsError } from '@/application/use-cases/create-verification-job/insufficient-funds-error.ts'
import { IdempotencyConflictError } from '@/application/use-cases/create-verification-job/idempotency-conflict-error.ts'

const userId = 'user-42'

vi.mock(import('@/adapters/inbound/http/middleware/require-verified-user.ts'), () => ({
    requireVerifiedUser: async (c, next) => {
        c.set('user', {
            id: userId,
            name: 'Test User',
            email: 'owner@example.test',
            emailVerified: true,
            image: null,
        })

        await next()
    },
}))

describe('Verification Job Routes', () => {
    describe('POST /v1/verification-jobs', () => {
        const jobId = 'job-123'
        const idempotencyKey = 'idempotency-key'

        const execute = vi.fn<CreateVerificationJob['execute']>()
        const app = new Hono<WorkerEnvironment>()

        app.route(
            '/v1/verification-jobs',
            verificationJobRoutes(() => ({ execute })),
        )

        beforeEach(() => {
            execute.mockReset()
        })

        async function sendRequest(input: object, headers?: Record<string, string>): Promise<Response> {
            return app.request('/v1/verification-jobs', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': idempotencyKey,
                    ...headers,
                },
                body: JSON.stringify(input),
            })
        }

        test('should create a job for the authenticated user and return its ID', async () => {
            execute.mockResolvedValueOnce({ jobId })

            const response = await sendRequest({ emails: ['   HELLO@EXAMPLE.COM   '] })

            expect(execute).toHaveBeenCalledTimes(1)
            expect(execute).toHaveBeenCalledWith({
                userId,
                idempotencyKey,
                emails: ['HELLO@example.com'],
            })

            expect(response.status).toBe(202)
            await expect(response.json()).resolves.toEqual({ jobId })
        })

        test.for([
            { description: 'empty email list', input: { emails: [] } },
            { description: 'invalid emails', input: { emails: ['invalid-email'] } },
            { description: 'emails are null', input: { emails: null } },
            { description: 'emails are undefined', input: {} },
            {
                description: 'client-supplied userId',
                input: { emails: ['hello@example.com'], userId: '123' },
            },
            {
                description: 'too many emails',
                input: { emails: Array<string>(1_001).fill('hello@example.com') },
            },
        ])('should return 400 when $description', async ({ input }) => {
            const response = await sendRequest(input)

            expect(execute).not.toHaveBeenCalled()
            expect(response.status).toBe(400)
            await expect(response.json()).resolves.toEqual({ code: 'invalid_request_body' })
        })

        test.for([1, 1_000])('should accept %i emails', async count => {
            execute.mockResolvedValueOnce({ jobId })

            const response = await sendRequest({ emails: Array<string>(count).fill('hello@example.com') })

            expect(response.status).toBe(202)
            await expect(response.json()).resolves.toEqual({ jobId })
        })

        test.for(['     ', ''])('should return 400 when idempotency key header is %s', async key => {
            const response = await sendRequest({ emails: ['hello@example.com'] }, { 'Idempotency-Key': key })

            expect(execute).not.toHaveBeenCalled()
            expect(response.status).toBe(400)
            await expect(response.json()).resolves.toEqual({ code: 'idempotency_key_required' })
        })

        test('should return 400 when idempotency key is missing', async () => {
            const response = await app.request('/v1/verification-jobs', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ emails: ['hello@example.com'] }),
            })

            expect(execute).not.toHaveBeenCalled()
            expect(response.status).toBe(400)
            await expect(response.json()).resolves.toEqual({ code: 'idempotency_key_required' })
        })

        test.for([
            { status: 402, code: 'insufficient_funds', error: new InsufficientFundsError() },
            { status: 409, code: 'idempotency_conflict', error: new IdempotencyConflictError() },
        ])('should return $status when the use case throws $error.name', async ({ status, code, error }) => {
            execute.mockRejectedValueOnce(error)

            const response = await sendRequest({ emails: ['hello@example.com'] })

            expect(response.status).toBe(status)
            await expect(response.json()).resolves.toEqual({ code })
        })
    })
})
