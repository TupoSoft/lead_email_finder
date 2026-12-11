import type { MiddlewareHandler } from 'hono'
import { environmentSchema, WorkerEnvironment } from '@/environment.ts'
import { createDatabase } from '@/database/connection.ts'
import { D1CreditAccountsRepository } from '@/adapters/outbound/d1-credit-accounts-repository.ts'
import { createAuth } from '@/auth.ts'

export const requireVerifiedUser: MiddlewareHandler<WorkerEnvironment> = async (c, next) => {
    c.header('Cache-Control', 'no-store')

    const auth = createAuth(createDatabase(c.env.DB), c.env)
    const result = await auth.api.getSession({ headers: c.req.raw.headers, returnHeaders: true })

    for (const cookie of result.headers.getSetCookie()) {
        c.header('Set-Cookie', cookie, { append: true })
    }

    if (!result.response) {
        return c.json({ code: 'authentication_required' }, 401)
    }

    if (!result.response.user.emailVerified) {
        return c.json({ code: 'email_verification_required' }, 403)
    }

    const currentUser = result.response.user

    // Repair an identity/session committed before an interrupted provisioning attempt.
    const creditAccounts = new D1CreditAccountsRepository(createDatabase(c.env.DB))
    const allowance = environmentSchema.shape.INITIAL_CREDIT_ALLOWANCE.parse(c.env.INITIAL_CREDIT_ALLOWANCE)

    await creditAccounts.provision(currentUser.id, allowance)

    c.set('user', {
        id: currentUser.id,
        name: currentUser.name,
        email: currentUser.email,
        emailVerified: currentUser.emailVerified,
        image: currentUser.image ?? null,
    })

    return next()
}
