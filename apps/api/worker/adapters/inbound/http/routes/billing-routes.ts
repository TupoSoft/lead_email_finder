import { Hono } from 'hono'
import { createServices } from '@/bootstrap/container'
import type { WorkerEnvironment } from '@/environment'
import { requireVerifiedUser } from '@/adapters/inbound/http/middleware/require-verified-user.ts'

export const billingRoutes = new Hono<WorkerEnvironment>().get('/summary', requireVerifiedUser, async context => {
    const { creditAccounts } = createServices(context.env)
    const summary = await creditAccounts.getSummary(context.get('user').id)

    return context.json(summary)
})
