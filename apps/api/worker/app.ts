import { Hono } from 'hono'
import { requestId } from 'hono/request-id'
import { bodyLimit } from 'hono/body-limit'
import { auth } from './auth'
import type { WorkerEnvironment } from './environment'
import { healthRoutes } from '@/adapters/inbound/http/routes/health-routes'
import { requestLogger } from '@/adapters/inbound/http/middleware/request-logger'
import { errorHandler } from '@/adapters/inbound/http/middleware/error-handler'
import { billingRoutes } from '@/adapters/inbound/http/routes/billing-routes'
import verificationJobRoutes from '@/adapters/inbound/http/routes/verification-job-routes.ts'
import { D1VerificationJobAdmissionRepository } from '@/adapters/outbound/d1-verification-job-admission-repository.ts'
import { CreateVerificationJob } from '@/application/use-cases/create-verification-job/create-verification-job.ts'
import { createDatabase } from '@/database/connection.ts'
import { requireApplicationMutation } from '@/adapters/inbound/http/middleware/require-application-mutation.ts'
import { requireVerifiedUser } from '@/adapters/inbound/http/middleware/require-verified-user.ts'

const REQUEST_BODY_MAX_SIZE = 512 * 1024

const app = new Hono<WorkerEnvironment>()

app.use(requestId({ limitLength: 0 }), requestLogger)
app.use(
    bodyLimit({
        maxSize: REQUEST_BODY_MAX_SIZE,
        onError: c => {
            return c.json({ code: 'request_body_too_large' }, 413)
        },
    }),
)

app.use('/v1/*', requireApplicationMutation)
app.all('/v1/auth/*', context => auth(context.env, context.get('requestId')).handler(context.req.raw))
app.get('/v1/me', requireVerifiedUser, context => context.json({ user: context.get('user') }))
app.route('/v1/billing', billingRoutes)
app.route(
    '/v1/verification-jobs',
    verificationJobRoutes(env => {
        const database = createDatabase(env.DB)
        const repository = new D1VerificationJobAdmissionRepository(database)
        return new CreateVerificationJob(repository)
    }),
)
app.route('/health', healthRoutes)
app.notFound(context => context.text('Not Found', 404))
app.onError(errorHandler)

export default app
