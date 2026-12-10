import type { MiddlewareHandler } from 'hono'
import { routePath } from 'hono/route'
import type { WorkerEnvironment } from '@/environment'

export const requestLogger: MiddlewareHandler<WorkerEnvironment> = async (c, next) => {
    const startedAt = performance.now()

    await next()

    const method = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)$/.test(c.req.method)
        ? c.req.method
        : 'OTHER'
    const matchedRoute = routePath(c, -1)
    const route = matchedRoute === '*' || matchedRoute === '/*' || matchedRoute === '' ? 'unmatched' : matchedRoute

    console.info({
        event: 'request_completed',
        requestId: c.get('requestId'),
        method,
        route,
        status: c.res.status,
        durationMs: Math.round(performance.now() - startedAt),
    })
}
