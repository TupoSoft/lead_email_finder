import { sValidator } from '@hono/standard-validator'
import { z } from 'zod'
import { nonBlank } from '@/shared/validation/non-blank.ts'

export const requireIdempotencyKey = sValidator('header', z.object({ 'idempotency-key': nonBlank }), (result, c) => {
    if (!result.success) {
        return c.json({ code: 'idempotency_key_required' }, 400)
    }
})
