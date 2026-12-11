import { WorkerEnvironment } from '@/environment.ts'
import { CreateVerificationJob } from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { Hono } from 'hono'
import { sValidator } from '@hono/standard-validator'
import { z } from 'zod'
import { nonBlankEmail } from '@/shared/validation/non-blank.ts'
import { MAX_INLINE_EMAILS } from '@/shared/policies/verification-job-limits.ts'
import { requireIdempotencyKey } from '@/adapters/inbound/http/middleware/require-idempotency-key.ts'
import { InsufficientFundsError } from '@/application/use-cases/create-verification-job/insufficient-funds-error.ts'
import { IdempotencyConflictError } from '@/application/use-cases/create-verification-job/idempotency-conflict-error.ts'
import { requireVerifiedUser } from '@/auth.ts'

const createBodySchema = z.strictObject({
    emails: z.array(nonBlankEmail).min(1).max(MAX_INLINE_EMAILS),
})

export default function verificationJobRoutes(
    createUseCase: (env: WorkerEnvironment['Bindings']) => Pick<CreateVerificationJob, 'execute'>,
): Hono<WorkerEnvironment> {
    const app = new Hono<WorkerEnvironment>()

    app.use('/*', requireVerifiedUser)

    app.post('/', requireIdempotencyKey, sValidator('json', createBodySchema), async c => {
        const idempotencyKey = c.req.valid('header')['idempotency-key']
        const { emails } = c.req.valid('json')
        const { id: userId } = c.get('user')

        const useCase = createUseCase(c.env)

        try {
            const result = await useCase.execute({
                userId,
                emails,
                idempotencyKey,
            })

            return c.json(result, 202)
        } catch (error: unknown) {
            if (error instanceof InsufficientFundsError) {
                return c.json({ error: error.message }, 402)
            }

            if (error instanceof IdempotencyConflictError) {
                return c.json({ error: error.message }, 409)
            }

            throw error
        }
    })

    return app
}
