import { createHmac, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { Database } from '@/database/connection'

export const testAuthSecret = 'test-only-better-auth-secret-at-least-thirty-two-characters'

export async function seedTestSession(
    database: Database,
    verified = true,
): Promise<{ userId: string; cookie: string }> {
    const userId = randomUUID()
    const token = randomUUID()
    const now = Date.now()

    await database.run(sql`
        insert into users (id, name, email, email_verified, created_at, updated_at)
        values (${userId}, 'Test User', ${`${userId}@example.test`}, ${Number(verified)}, ${now}, ${now})
    `)
    await database.run(sql`
        insert into sessions (id, user_id, token, expires_at, created_at, updated_at)
        values (${randomUUID()}, ${userId}, ${token}, ${now + 86_400_000}, ${now}, ${now})
    `)

    const signature = createHmac('sha256', testAuthSecret).update(token).digest('base64')
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`

    return { userId, cookie }
}
