import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import { ZodError } from 'zod'
import { D1VerificationJobRepository } from '@/adapters/outbound/d1-verification-job-repository.ts'
import { createDatabase, type Database } from '@/database/connection.ts'
import { DatabaseOperationError } from '@/database/database-operation-error.ts'

function assertZodIssue(error: unknown, field: string): true {
    assert.ok(error instanceof ZodError)
    assert.ok(
        error.issues.some(issue => issue.path.length === 1 && issue.path[0] === field),
        `Expected a validation issue on ${field}`,
    )

    return true
}

describe(D1VerificationJobRepository.name, () => {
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

    async function seedUser(id: string): Promise<void> {
        const now = Date.now()

        await database.run(sql`
            insert into users (id, name, email, email_verified, created_at, updated_at)
            values (${id}, 'Test User', ${`${id}@example.test`}, 1, ${now}, ${now})
        `)
    }

    beforeEach(() => seedUser(userId))

    afterEach(async () => {
        await database.run(sql`delete from verification_jobs where user_id = ${userId}`)
        await database.run(sql`delete from users where id = ${userId}`)
    })

    afterAll(async () => {
        await platform?.dispose()
    })

    describe('create', () => {
        const inputObjectKey = `verification-inputs/${userId}.csv`

        it('creates a verification job with the supplied fields', async () => {
            const jobId = randomUUID()
            const totalCount = 3
            const repository = new D1VerificationJobRepository(database)

            const createdJob = await repository.create({ id: jobId, userId, totalCount, inputObjectKey })

            assert.partialDeepStrictEqual(createdJob, {
                id: jobId,
                userId,
                totalCount,
                inputObjectKey,
            })
            assert.ok(createdJob.createdAt instanceof Date)
            assert.ok(createdJob.updatedAt instanceof Date)
        })

        it('initializes job status and counters', async () => {
            const jobId = randomUUID()
            const repository = new D1VerificationJobRepository(database)

            const createdJob = await repository.create({ id: jobId, userId, totalCount: 3, inputObjectKey })

            assert.partialDeepStrictEqual(createdJob, {
                status: 'pending',
                processedCount: 0,
                billableCount: 0,
            })
        })

        it('creates a job without an input object key', async () => {
            const jobId = randomUUID()
            const repository = new D1VerificationJobRepository(database)

            const createdJob = await repository.create({ id: jobId, userId, totalCount: 3 })

            assert.equal(createdJob.inputObjectKey, null)
        })

        it('persists two jobs for one user at both valid total count boundaries', async () => {
            const emptyJobId = randomUUID()
            const largestJobId = randomUUID()
            const repository = new D1VerificationJobRepository(database)
            const reader = new D1VerificationJobRepository(database)

            const emptyJob = await repository.create({ id: emptyJobId, userId, totalCount: 0 })
            const largestJob = await repository.create({
                id: largestJobId,
                userId,
                totalCount: Number.MAX_SAFE_INTEGER,
                inputObjectKey,
            })

            const storedEmptyJob = await reader.getById({ jobId: emptyJobId, userId })
            const storedLargestJob = await reader.getById({ jobId: largestJobId, userId })

            assert.equal(emptyJob.totalCount, 0)
            assert.equal(largestJob.totalCount, Number.MAX_SAFE_INTEGER)
            assert.deepEqual(storedEmptyJob, emptyJob)
            assert.deepEqual(storedLargestJob, largestJob)
        })

        it('rejects invalid total counts without creating jobs', async () => {
            const repository = new D1VerificationJobRepository(database)
            const invalidTotalCounts = [
                -1,
                1.5,
                Number.NaN,
                Number.POSITIVE_INFINITY,
                Number.NEGATIVE_INFINITY,
                Number.MAX_SAFE_INTEGER + 1,
            ]

            for (const totalCount of invalidTotalCounts) {
                const jobId = randomUUID()

                await assert.rejects(
                    () => repository.create({ id: jobId, userId, totalCount, inputObjectKey }),
                    (error: unknown) => assertZodIssue(error, 'totalCount'),
                    `Expected a validation error for totalCount ${totalCount}`,
                )
            }

            const storedJobs = await database.all(sql`select id from verification_jobs where user_id = ${userId}`)

            assert.deepEqual(storedJobs, [])
        })

        it('rejects an empty job ID', async () => {
            const jobId = ''
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.create({ id: jobId, userId, totalCount: 3 }),
                (error: unknown) => assertZodIssue(error, 'id'),
            )

            const storedJobs = await database.all(sql`select id from verification_jobs where user_id = ${userId}`)

            assert.deepEqual(storedJobs, [])
        })

        it('rejects a whitespace-only job ID', async () => {
            const jobId = ' \t\n '
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.create({ id: jobId, userId, totalCount: 3 }),
                (error: unknown) => assertZodIssue(error, 'id'),
            )

            const storedJobs = await database.all(sql`select id from verification_jobs where user_id = ${userId}`)

            assert.deepEqual(storedJobs, [])
        })

        it('rejects an empty user ID', async () => {
            const jobId = randomUUID()
            const invalidUserId = ''
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.create({ id: jobId, userId: invalidUserId, totalCount: 3 }),
                (error: unknown) => assertZodIssue(error, 'userId'),
            )

            const storedJob = await database.get(sql`select id from verification_jobs where id = ${jobId}`)

            assert.equal(storedJob, undefined)
        })

        it('rejects a whitespace-only user ID', async () => {
            const jobId = randomUUID()
            const invalidUserId = ' \t\n '
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.create({ id: jobId, userId: invalidUserId, totalCount: 3 }),
                (error: unknown) => assertZodIssue(error, 'userId'),
            )

            const storedJob = await database.get(sql`select id from verification_jobs where id = ${jobId}`)

            assert.equal(storedJob, undefined)
        })

        it('rejects a job for a nonexistent user', async () => {
            const jobId = randomUUID()
            const missingUserId = randomUUID()
            const repository = new D1VerificationJobRepository(database)

            try {
                await assert.rejects(() => repository.create({ id: jobId, userId: missingUserId, totalCount: 3 }))

                const storedJob = await database.get(sql`select id from verification_jobs where id = ${jobId}`)

                assert.equal(storedJob, undefined)
            } finally {
                await database.run(sql`delete from verification_jobs where id = ${jobId}`)
            }
        })

        it('rejects a duplicate job ID', async () => {
            const jobId = randomUUID()
            const repository = new D1VerificationJobRepository(database)
            const userJobs = sql`select * from verification_jobs where user_id = ${userId}`

            await repository.create({ id: jobId, userId, totalCount: 3, inputObjectKey })
            const originalJob = await database.get(userJobs)
            assert.ok(originalJob)

            await assert.rejects(() => repository.create({ id: jobId, userId, totalCount: 5, inputObjectKey }))

            assert.deepEqual(await database.all(userJobs), [originalJob])
        })
    })

    describe('getById', () => {
        it('returns an existing job', async () => {
            const job = {
                id: randomUUID(),
                userId,
                status: 'running',
                totalCount: 8,
                processedCount: 5,
                billableCount: 3,
                inputObjectKey: `verification-inputs/${userId}.csv`,
            }
            const repository = new D1VerificationJobRepository(database)

            await database.run(sql`
                insert into verification_jobs (
                    id, user_id, status, total_count, processed_count, billable_count, input_object_key
                )
                values (
                    ${job.id}, ${job.userId}, ${job.status}, ${job.totalCount},
                    ${job.processedCount}, ${job.billableCount}, ${job.inputObjectKey}
                )
            `)

            const storedJob = await repository.getById({ jobId: job.id, userId })

            assert.partialDeepStrictEqual(storedJob, job)
        })

        it('returns null for a nonexistent job', async () => {
            const existingJobId = randomUUID()
            const missingJobId = randomUUID()
            const repository = new D1VerificationJobRepository(database)

            await database.run(sql`
                insert into verification_jobs (id, user_id, status, total_count)
                values (${existingJobId}, ${userId}, 'pending', 3)
            `)

            const storedJob = await repository.getById({ jobId: missingJobId, userId })

            assert.equal(storedJob, null)
        })

        it("does not return another user's job", async () => {
            const jobId = randomUUID()
            const otherUserId = randomUUID()
            const repository = new D1VerificationJobRepository(database)

            await seedUser(otherUserId)

            try {
                await database.run(sql`
                    insert into verification_jobs (id, user_id, status, total_count)
                    values (${jobId}, ${userId}, 'pending', 3)
                `)

                const storedJob = await repository.getById({ jobId, userId: otherUserId })

                assert.equal(storedJob, null)
            } finally {
                await database.run(sql`delete from users where id = ${otherUserId}`)
            }
        })

        it('maps timestamps to Date instances', async () => {
            const jobId = randomUUID()
            const createdAt = new Date('2026-01-02T03:04:05.123Z')
            const updatedAt = new Date('2026-01-02T03:06:07.456Z')
            const repository = new D1VerificationJobRepository(database)

            await database.run(sql`
                insert into verification_jobs (id, user_id, status, total_count, created_at, updated_at)
                values (${jobId}, ${userId}, 'pending', 3, ${createdAt.getTime()}, ${updatedAt.getTime()})
            `)

            const storedJob = await repository.getById({ jobId, userId })

            assert.ok(storedJob)
            assert.deepEqual(storedJob.createdAt, createdAt)
            assert.deepEqual(storedJob.updatedAt, updatedAt)
        })

        it('rejects an empty job ID', async () => {
            const jobId = ''
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.getById({ jobId, userId }),
                (error: unknown) => assertZodIssue(error, 'jobId'),
            )
        })

        it('rejects a whitespace-only job ID', async () => {
            const jobId = ' \t\n '
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.getById({ jobId, userId }),
                (error: unknown) => assertZodIssue(error, 'jobId'),
            )
        })

        it('rejects an empty user ID', async () => {
            const jobId = randomUUID()
            const invalidUserId = ''
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.getById({ jobId, userId: invalidUserId }),
                (error: unknown) => assertZodIssue(error, 'userId'),
            )
        })

        it('rejects a whitespace-only user ID', async () => {
            const jobId = randomUUID()
            const invalidUserId = ' \t\n '
            const repository = new D1VerificationJobRepository(database)

            await assert.rejects(
                () => repository.getById({ jobId, userId: invalidUserId }),
                (error: unknown) => assertZodIssue(error, 'userId'),
            )
        })

        it('propagates database failures', async () => {
            const jobId = randomUUID()
            const repository = new D1VerificationJobRepository(database)
            const databaseError = new Error('synthetic database read failure')
            const get = database.get.bind(database)

            const read = vi.spyOn(database, 'get').mockImplementationOnce(query => {
                const statement = get(query)

                vi.spyOn(statement, 'execute').mockRejectedValueOnce(databaseError)

                return statement
            })

            try {
                await assert.rejects(() => repository.getById({ jobId, userId }), DatabaseOperationError)
            } finally {
                read.mockRestore()
            }
        })
    })
})
