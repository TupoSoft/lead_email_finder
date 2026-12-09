import { z } from 'zod'

export const nonBlank = z.string().refine(arg => arg.trim().length > 0, {
    error: 'string must be nonblank',
})

export const nonBlankEmail = z
    .string()
    .check(z.trim(), z.email())
    .transform(email => {
        const separator = email.lastIndexOf('@')

        // RFC 5321, Section 2.4: The local-part of a mailbox MUST BE treated as case sensitive
        return email.slice(0, separator + 1) + email.slice(separator + 1).toLowerCase()
    })
