import { z } from 'zod'

export const nonBlank = z.string().refine(arg => arg.trim().length > 0, {
    error: 'string must be nonblank',
})

export const nonBlankEmail = z.string().check(z.trim(), z.email(), z.toLowerCase())
