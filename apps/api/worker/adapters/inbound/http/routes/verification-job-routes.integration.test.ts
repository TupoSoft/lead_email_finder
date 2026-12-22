import { readFile } from 'node:fs/promises'
import { exportSql } from 'drizzle-kit/cli'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { createDatabase, type Database } from '@/database/connection.ts'
import { seedTestSession, testAuthSecret } from '@/test/seed-session'

type Admission = {
    jobs: { id: string; user_id: string; status: string; total_count: number }[]
    items: { job_id: string; email: string }[]
    reservations: { user_id: string; operation_id: string; amount: number; state: string }[]
    keys: { user_id: string; key: string; resource_id: string }[]
}

describe('POST /v1/verification-jobs', () => {
    const origin = 'http://localhost:53000'
    const idempotencyKey = 'idempotency-key'
    const validBody = JSON.stringify({ emails: ['  Owner@EXAMPLE.TEST  '] })

    const server = createTestHarness({
        workers: [
            {
                configPath: './wrangler.jsonc',
                vars: { APP_BASE_URL: origin, INITIAL_CREDIT_ALLOWANCE: '1' },
                secrets: {
                    BETTER_AUTH_SECRET: testAuthSecret,
                    GOOGLE_CLIENT_ID: 'test-google-client-id',
                    GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
                },
            },
        ],
    })

    let database: Database
    let headers: Record<string, string>
    let schemaStatements: string[] = []

    beforeAll(async () => {
        const schema = await exportSql({
            dialect: 'sqlite',
            schema: './worker/database/schema/!(*.test).ts',
        })

        if (schema.status === 'error') {
            throw new Error('Failed to export the Drizzle schema', { cause: schema.error })
        }

        const triggerSql = await readFile('./scripts/create-triggers.sql', 'utf-8')
        schemaStatements = [...schema.statements, ...unstable_splitSqlQuery(triggerSql)]

        await server.listen()
    })

    beforeEach(async () => {
        const { DB } = await server.getWorker<Env>().getEnv()
        database = createDatabase(DB)

        const statements = schemaStatements.map(statement => DB.prepare(statement))

        await DB.batch(statements)

        headers = {
            Origin: origin,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
        }
    })

    afterEach(async () => {
        await server.reset()
    })

    afterAll(async () => {
        await server.close()
    })

    function post(body = validBody): ReturnType<typeof server.fetch> {
        return server.fetch('/v1/verification-jobs', { method: 'POST', headers, body })
    }

    async function readAdmission(): Promise<Admission> {
        return {
            jobs: await database.all(sql`select id, user_id, status, total_count from verification_jobs`),
            items: await database.all(sql`select job_id, email from verification_job_items`),
            reservations: await database.all(sql`select user_id, operation_id, amount, state from credit_reservations`),
            keys: await database.all(sql`select user_id, key, resource_id from idempotency_keys`),
        }
    }

    const noAdmission = { jobs: [], items: [], reservations: [], keys: [] }

    test('requires an authenticated user', async () => {
        const response = await post()

        expect(response.status).toBe(401)
        await expect(response.json()).resolves.toEqual({ code: 'authentication_required' })
    })

    test('rejects an unverified user', async () => {
        const { cookie } = await seedTestSession(database, false)
        headers.Cookie = cookie

        const response = await post()

        expect(response.status).toBe(403)
        await expect(response.json()).resolves.toEqual({ code: 'email_verification_required' })
    })

    describe('with a verified session', () => {
        let userId: string

        beforeEach(async () => {
            const session = await seedTestSession(database)
            userId = session.userId
            headers.Cookie = session.cookie
        })

        test('rejects a request from another origin', async () => {
            headers.Origin = 'https://other.example.test'

            const response = await post()

            expect(response.status).toBe(403)
            await expect(response.json()).resolves.toEqual({ code: 'origin_not_allowed' })
        })

        test('requires a JSON content type', async () => {
            headers['Content-Type'] = 'text/plain'

            const response = await post()

            expect(response.status).toBe(415)
            await expect(response.json()).resolves.toEqual({ code: 'json_required' })
        })

        test('rejects a body larger than 512 KiB before validating the payload', async () => {
            const response = await post(validBody.padEnd(512 * 1024 + 1))

            expect(response.status).toBe(413)
            await expect(response.json()).resolves.toEqual({ code: 'request_body_too_large' })
            await expect(readAdmission()).resolves.toEqual(noAdmission)
        })

        test('requires an idempotency key', async () => {
            delete headers['Idempotency-Key']

            const response = await post()

            expect(response.status).toBe(400)
            await expect(response.json()).resolves.toEqual({ code: 'idempotency_key_required' })
            await expect(readAdmission()).resolves.toEqual(noAdmission)
        })

        test.for([
            { description: 'an empty body', body: '' },
            { description: 'malformed JSON', body: '{' },
            { description: 'an empty email list', body: JSON.stringify({ emails: [] }) },
        ])('rejects $description without admitting a job', async ({ body }) => {
            const response = await post(body)

            expect(response.status).toBe(400)
            await expect(response.json()).resolves.toEqual({ code: 'invalid_request_body' })
            await expect(readAdmission()).resolves.toEqual(noAdmission)
        })

        test('creates a job and replays it without reserving credits twice', async () => {
            const created = await post()

            expect(created.status).toBe(202)

            const admission = await readAdmission()
            const jobId = admission.jobs[0]?.id

            expect(jobId).toBeTruthy()
            await expect(created.json()).resolves.toEqual({ jobId })
            expect(admission).toEqual({
                jobs: [{ id: jobId, user_id: userId, status: 'pending', total_count: 1 }],
                items: [{ job_id: jobId, email: 'Owner@example.test' }],
                reservations: [{ user_id: userId, operation_id: jobId, amount: 1, state: 'reserved' }],
                keys: [{ user_id: userId, key: idempotencyKey, resource_id: jobId }],
            })

            const replay = await post()

            expect(replay.status).toBe(202)
            await expect(replay.json()).resolves.toEqual({ jobId })
            await expect(readAdmission()).resolves.toEqual(admission)
        })

        test('rejects a different payload under the same key and preserves the original job', async () => {
            const created = await post()
            expect(created.status).toBe(202)

            const admission = await readAdmission()

            const conflict = await post(JSON.stringify({ emails: ['another@example.test'] }))

            expect(conflict.status).toBe(409)
            await expect(conflict.json()).resolves.toEqual({ code: 'idempotency_conflict' })
            await expect(readAdmission()).resolves.toEqual(admission)
        })

        test('rejects a job that exceeds the available credits without consuming the key', async () => {
            const response = await post(JSON.stringify({ emails: ['one@example.test', 'two@example.test'] }))

            expect(response.status).toBe(402)
            await expect(response.json()).resolves.toEqual({ code: 'insufficient_funds' })
            await expect(readAdmission()).resolves.toEqual(noAdmission)
        })
    })
})
