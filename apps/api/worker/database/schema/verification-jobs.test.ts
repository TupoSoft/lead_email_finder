import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, it } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import { createDatabase, type Database } from '@/database/connection.ts'

describe('verification_jobs schema', () => {
    const userId = randomUUID()

    let platform: PlatformProxy<Pick<Env, 'DB'>>
    let database: Database

    beforeAll(async () => {
        platform = await getPlatformProxy<Pick<Env, 'DB'>>({
            configPath: resolve(import.meta.dirname, '../../../wrangler.jsonc'),
            persist: {
                path: resolve(import.meta.dirname, '../../../.wrangler/state/test/v3'),
            },
            remoteBindings: false,
            envFiles: [],
        })

        database = createDatabase(platform.env.DB)
    })

    afterEach(async () => {
        await database.run(sql`delete from verification_jobs where user_id = ${userId}`)
        await database.run(sql`delete from users where id = ${userId}`)
    })

    afterAll(async () => {
        await platform?.dispose()
    })

    it('rejects a database insert without a job ID', async () => {
        const now = Date.now()

        await database.run(sql`
            insert into users (id, name, email, email_verified, created_at, updated_at)
            values (${userId}, 'Test User', ${`${userId}@example.test`}, 1, ${now}, ${now})
        `)

        await assert.rejects(
            () =>
                database.run(sql`
                    -- noinspection SqlInsertValues
                    insert into verification_jobs (user_id, status, total_count)
                    values (${userId}, 'pending', 3)
                    `),
            (error: unknown) => {
                assert.ok(error instanceof Error)
                assert.ok(error.cause instanceof Error)
                assert.match(error.cause.message, /not null constraint failed: verification_jobs\.id/i)

                return true
            },
        )
    })
})
