import { beforeEach, describe, vi, it, expect } from 'vitest'
import { CreateVerificationJob } from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { Hono } from 'hono'
import { WorkerEnvironment } from '@/environment.ts'
import verificationJobRoutes from '@/adapters/inbound/http/routes/verification-job-routes.ts'

describe('Verification Job Routes', () => {
    describe('POST /v1/verification-jobs', () => {
        const jobId = 'job-123'
        const userId = 'user-42'
        const idempotencyKey = 'idempotency-key'

        const execute = vi.fn<CreateVerificationJob['execute']>()
        const app = new Hono<WorkerEnvironment>()

        app.use('*', async (c, next) => {
            c.set('user', {
                id: userId,
                name: 'Test User',
                email: 'owner@example.test',
                emailVerified: true,
                image: null,
            })

            await next()
        })

        app.route(
            '/v1/verification-jobs',
            verificationJobRoutes(() => ({ execute })),
        )

        beforeEach(() => {
            execute.mockReset()
        })

        it('should create a job for the authenticated user and return its ID', async () => {
            execute.mockResolvedValueOnce({ jobId })

            const response = await app.request('/v1/verification-jobs', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': idempotencyKey,
                },
                body: JSON.stringify({ emails: ['   HELLO@EXAMPLE.COM   '] }),
            })

            expect(execute).toHaveBeenCalledTimes(1)
            expect(execute).toHaveBeenCalledWith({
                userId,
                idempotencyKey,
                emails: ['HELLO@example.com'],
            })

            expect(response.status).toBe(201)
            await expect(response.json()).resolves.toEqual({ jobId })
        })
    })
})
