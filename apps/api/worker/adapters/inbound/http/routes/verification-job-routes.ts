import { Hono, type HonoRequest } from 'hono'
import { z } from 'zod'
import type { WorkerEnvironment } from '@/environment.ts'
import type { CreateVerificationJob } from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { nonBlankEmail } from '@/shared/validation/non-blank.ts'
import { MAX_INLINE_EMAILS } from '@/shared/policies/verification-job-limits.ts'
import { requireIdempotencyKey } from '@/adapters/inbound/http/middleware/require-idempotency-key.ts'
import { requireVerifiedUser } from '@/adapters/inbound/http/middleware/require-verified-user.ts'
import { InsufficientFundsError } from '@/application/use-cases/create-verification-job/insufficient-funds-error.ts'
import { IdempotencyConflictError } from '@/application/use-cases/create-verification-job/idempotency-conflict-error.ts'

const createBodySchema = z.strictObject({
    emails: z.array(nonBlankEmail).min(1).max(MAX_INLINE_EMAILS),
})

async function readCreateBody(request: HonoRequest): Promise<z.infer<typeof createBodySchema> | null> {
    let body: unknown

    try {
        body = await request.json<unknown>()
    } catch (error) {
        if (error instanceof SyntaxError) {
            return null
        }

        throw error
    }

    const result = createBodySchema.safeParse(body)

    return result.success ? result.data : null
}

export default function verificationJobRoutes(
    createUseCase: (env: WorkerEnvironment['Bindings']) => Pick<CreateVerificationJob, 'execute'>,
): Hono<WorkerEnvironment> {
    const app = new Hono<WorkerEnvironment>()

    app.use('/*', requireVerifiedUser)

    app.post('/', requireIdempotencyKey, async c => {
        const body = await readCreateBody(c.req)

        if (!body) {
            return c.json({ code: 'invalid_request_body' }, 400)
        }

        const idempotencyKey = c.req.valid('header')['idempotency-key']
        const { id: userId } = c.get('user')
        const useCase = createUseCase(c.env)

        try {
            const result = await useCase.execute({
                userId,
                emails: body.emails,
                idempotencyKey,
            })

            return c.json(result, 202)
        } catch (error: unknown) {
            if (error instanceof InsufficientFundsError) {
                return c.json({ code: 'insufficient_funds' }, 402)
            }

            if (error instanceof IdempotencyConflictError) {
                return c.json({ code: 'idempotency_conflict' }, 409)
            }

            throw error
        }
    })

    return app
}
