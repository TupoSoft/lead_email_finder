import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import { D1CreditAccountsRepository } from '@/adapters/outbound/d1-credit-accounts-repository.ts'
import { D1CreditReservationRepository } from '@/adapters/outbound/d1-credit-reservation-repository.ts'
import { D1VerificationJobAdmissionRepository } from '@/adapters/outbound/d1-verification-job-admission-repository.ts'
import type {
    AdmitVerificationJobInput,
    JobAdmissionResult,
} from '@/application/ports/verification-job-admission-repository.ts'
import { createDatabase, type Database } from '@/database/connection.ts'

function createAdmissionInput(
    input: Omit<AdmitVerificationJobInput, 'idempotencyKey' | 'requestHash'>,
): AdmitVerificationJobInput {
    return {
        ...input,
        idempotencyKey: randomUUID(),
        requestHash: 'a'.repeat(64),
    }
}

describe(D1VerificationJobAdmissionRepository.name, () => {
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
        await database.run(sql`delete from users where id = ${userId}`)
    })

    afterAll(async () => {
        await platform?.dispose()
    })

    describe('admit', () => {
        async function assertNoAdmissionRecords(ownerId: string): Promise<void> {
            const jobs = await database.all(sql`select id from verification_jobs where user_id = ${ownerId}`)
            const reservations = await database.all(sql`
                select operation_id from credit_reservations where user_id = ${ownerId}
            `)
            const idempotencyKeys = await database.all(sql`select key from idempotency_keys where user_id = ${ownerId}`)

            assert.deepEqual(jobs, [], 'Expected no verification jobs')
            assert.deepEqual(reservations, [], 'Expected no credit reservations')
            assert.deepEqual(idempotencyKeys, [], 'Expected no idempotency keys')
        }

        async function assertSingleAdmission(input: AdmitVerificationJobInput): Promise<void> {
            const jobs = await database.all(sql`
                select id, total_count from verification_jobs where user_id = ${input.userId}
            `)
            const reservations = await database.all(sql`
                select operation_id, amount, state from credit_reservations where user_id = ${input.userId}
            `)
            const idempotencyKeys = await database.all(sql`
                select key, request_hash, resource_id from idempotency_keys where user_id = ${input.userId}
            `)

            assert.deepEqual(jobs, [{ id: input.id, total_count: input.totalCount }])
            assert.deepEqual(reservations, [{ operation_id: input.id, amount: input.totalCount, state: 'reserved' }])
            assert.deepEqual(idempotencyKeys, [
                { key: input.idempotencyKey, request_hash: input.requestHash, resource_id: input.id },
            ])
        }

        describe('successful admission', () => {
            it('admits when credits exactly match', async () => {
                const totalCount = 5
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const result = await repository.admit(input)

                assert.equal(result.kind, 'admitted')
                assert.deepEqual(await credits.getSummary(userId), {
                    balance: totalCount,
                    reserved: totalCount,
                    available: 0,
                })
            })

            it('admits when credits exceed the cost', async () => {
                const balance = 5
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, balance)

                const result = await repository.admit(input)

                assert.equal(result.kind, 'admitted')
                assert.deepEqual(await credits.getSummary(userId), {
                    balance,
                    reserved: totalCount,
                    available: balance - totalCount,
                })
            })

            it('creates one job and one reservation', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const result = await repository.admit(input)

                const jobs = await database.all(sql`
                    select id, total_count from verification_jobs where user_id = ${userId}
                `)
                const reservations = await database.all(sql`
                    select operation_id, amount, state from credit_reservations where user_id = ${userId}
                `)

                assert.equal(result.kind, 'admitted')
                assert.deepEqual(jobs, [{ id: jobId, total_count: totalCount }])
                assert.deepEqual(reservations, [{ operation_id: jobId, amount: totalCount, state: 'reserved' }])
            })

            it('persists the input object key', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const inputObjectKey = `verification-inputs/${jobId}.csv`
                const input = createAdmissionInput({ id: jobId, userId, totalCount, inputObjectKey })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const result = await repository.admit(input)

                const storedJob = await database.get(sql`
                    select input_object_key from verification_jobs where id = ${jobId} and user_id = ${userId}
                `)

                assert.equal(result.kind, 'admitted')
                assert.deepEqual(storedJob, { input_object_key: inputObjectKey })
            })

            it('initializes job status and counters', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const result = await repository.admit(input)

                const storedJob = await database.get(sql`
                    select status, processed_count, billable_count
                    from verification_jobs
                    where id = ${jobId} and user_id = ${userId}
                `)

                assert.equal(result.kind, 'admitted')
                assert.deepEqual(storedJob, {
                    status: 'pending',
                    processed_count: 0,
                    billable_count: 0,
                })
            })
        })

        describe('insufficient credits', () => {
            it('rejects when credits are insufficient', async () => {
                const availableCredits = 2
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, availableCredits)

                const result = await repository.admit(input)

                assert.equal(result.kind, 'insufficient-funds')
            })

            it('accounts for existing reservations', async () => {
                const balance = 5
                const reservedCredits = 3
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, balance)
                await database.run(sql`
                    insert into credit_reservations (user_id, operation_id, amount, state)
                    values (${userId}, ${randomUUID()}, ${reservedCredits}, 'reserved')
                `)

                const result = await repository.admit(input)

                assert.equal(result.kind, 'insufficient-funds')
            })

            it('does not persist either record', async () => {
                const availableCredits = 2
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, availableCredits)

                const result = await repository.admit(input)

                const jobs = await database.all(sql`
                    select id from verification_jobs where user_id = ${userId}
                `)
                const reservations = await database.all(sql`
                    select operation_id from credit_reservations where user_id = ${userId}
                `)

                assert.equal(result.kind, 'insufficient-funds')
                assert.deepEqual(jobs, [])
                assert.deepEqual(reservations, [])
            })

            it('allows retry after receiving credits', async () => {
                const initialCredits = 2
                const additionalCredits = 1
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount: 3 })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, initialCredits)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'insufficient-funds')

                await database.run(sql`
                    insert into credit_ledger (id, user_id, operation_id, delta, reason)
                    values (${randomUUID()}, ${userId}, ${randomUUID()}, ${additionalCredits}, 'test_adjustment')
                `)

                const retryResult = await repository.admit(input)

                assert.equal(retryResult.kind, 'admitted')
            })
        })

        describe('idempotency', () => {
            it('replays identical admission', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const inputObjectKey = `verification-inputs/${jobId}.csv`
                const input = createAdmissionInput({ id: jobId, userId, totalCount, inputObjectKey })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const replayResult = await repository.admit(input)
                const jobs = await database.all(sql`
                    select id from verification_jobs where user_id = ${userId}
                `)
                const reservations = await database.all(sql`
                    select operation_id, amount, state from credit_reservations where user_id = ${userId}
                `)

                assert.deepEqual(replayResult, { kind: 'replay', job: initialResult.job })
                assert.deepEqual(jobs, [{ id: jobId }])
                assert.deepEqual(reservations, [{ operation_id: jobId, amount: totalCount, state: 'reserved' }])
            })

            it('rejects a different total count', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const result = await repository.admit({
                    ...input,
                    totalCount: 4,
                    requestHash: 'b'.repeat(64),
                })
                const jobs = await database.all(sql`
                    select id, total_count from verification_jobs where user_id = ${userId}
                `)
                const reservations = await database.all(sql`
                    select operation_id, amount, state from credit_reservations where user_id = ${userId}
                `)

                assert.equal(result.kind, 'conflict')
                assert.deepEqual(jobs, [{ id: jobId, total_count: totalCount }])
                assert.deepEqual(reservations, [{ operation_id: jobId, amount: totalCount, state: 'reserved' }])
            })

            it('rejects a different input file', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const inputObjectKey = `verification-inputs/${jobId}.csv`
                const input = createAdmissionInput({ id: jobId, userId, totalCount, inputObjectKey })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const result = await repository.admit({
                    ...input,
                    inputObjectKey: `verification-inputs/${jobId}-replacement.csv`,
                    requestHash: 'b'.repeat(64),
                })
                const jobs = await database.all(sql`
                    select id, input_object_key from verification_jobs where user_id = ${userId}
                `)
                const reservations = await database.all(sql`
                    select operation_id, amount, state from credit_reservations where user_id = ${userId}
                `)

                assert.equal(result.kind, 'conflict')
                assert.deepEqual(jobs, [{ id: jobId, input_object_key: inputObjectKey }])
                assert.deepEqual(reservations, [{ operation_id: jobId, amount: totalCount, state: 'reserved' }])
            })

            it('replays a completed job', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const billableCount = 2
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const completedAt = new Date(initialResult.job.updatedAt.getTime() + 1)
                await database.run(sql`
                    update verification_jobs
                    set status = 'completed',
                        processed_count = ${totalCount},
                        billable_count = ${billableCount},
                        updated_at = ${completedAt.getTime()}
                    where id = ${jobId} and user_id = ${userId}
                `)

                const replayResult = await repository.admit(input)

                assert.deepEqual(replayResult, {
                    kind: 'replay',
                    job: {
                        ...initialResult.job,
                        status: 'completed',
                        processedCount: totalCount,
                        billableCount,
                        updatedAt: completedAt,
                    },
                })
            })

            it('does not reopen a closed reservation', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const reservations = new D1CreditReservationRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const releaseResult = await reservations.release(userId, jobId)

                assert.equal(releaseResult.kind, 'released')

                const replayResult = await repository.admit(input)
                const storedReservations = await database.all(sql`
                    select operation_id, amount, state from credit_reservations where user_id = ${userId}
                `)

                assert.deepEqual(replayResult, { kind: 'replay', job: initialResult.job })
                assert.deepEqual(storedReservations, [{ operation_id: jobId, amount: totalCount, state: 'released' }])
                assert.deepEqual(await credits.getSummary(userId), {
                    balance: totalCount,
                    reserved: 0,
                    available: totalCount,
                })
            })

            it('replays the original job when the key is retried with a new job ID', async () => {
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const replayResult = await repository.admit({ ...input, id: randomUUID() })

                assert.deepEqual(replayResult, { kind: 'replay', job: initialResult.job })
                await assertSingleAdmission(input)
                assert.deepEqual(await credits.getSummary(userId), {
                    balance: 10,
                    reserved: totalCount,
                    available: 10 - totalCount,
                })
            })

            it('replays a retry with a new job ID when credits are exhausted', async () => {
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const replayResult = await repository.admit({ ...input, id: randomUUID() })

                assert.deepEqual(replayResult, { kind: 'replay', job: initialResult.job })
                await assertSingleAdmission(input)
            })

            it('rejects a different request with the same key and a new job ID', async () => {
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const result = await repository.admit({
                    ...input,
                    id: randomUUID(),
                    totalCount: 4,
                    requestHash: 'b'.repeat(64),
                })

                assert.deepEqual(result, { kind: 'conflict' })
                await assertSingleAdmission(input)
            })

            it('rejects a different request hash', async () => {
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const result = await repository.admit({ ...input, requestHash: 'b'.repeat(64) })

                assert.deepEqual(result, { kind: 'conflict' })
                await assertSingleAdmission(input)
            })

            it('rejects reusing a job ID under a different key', async () => {
                const totalCount = 3
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const initialResult = await repository.admit(input)

                assert.equal(initialResult.kind, 'admitted')

                const result = await repository.admit({ ...input, idempotencyKey: randomUUID() })

                assert.deepEqual(result, { kind: 'conflict' })
                await assertSingleAdmission(input)
            })
        })

        describe('atomicity', () => {
            it('rolls back when job creation fails', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                await database.run(
                    sql`
                        create trigger reject_admission_job_insert
                        before insert on verification_jobs
                        when new.id = ${jobId}
                        begin
                            select raise(abort, 'synthetic admission job insert failure');
                        end
                    `.inlineParams(),
                )

                try {
                    await assert.rejects(() => repository.admit(input), /synthetic admission job insert failure/)
                } finally {
                    await database.run(sql`drop trigger if exists reject_admission_job_insert`)
                }

                await assertNoAdmissionRecords(userId)
                assert.deepEqual(await credits.getSummary(userId), {
                    balance: totalCount,
                    reserved: 0,
                    available: totalCount,
                })
            })

            it('does not create a job when reservation fails', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                await database.run(
                    sql`
                        create trigger reject_admission_reservation_insert
                        before insert on credit_reservations
                        when new.operation_id = ${jobId}
                        begin
                            select raise(abort, 'synthetic admission reservation insert failure');
                        end
                    `.inlineParams(),
                )

                try {
                    await assert.rejects(
                        () => repository.admit(input),
                        /synthetic admission reservation insert failure/,
                    )
                } finally {
                    await database.run(sql`drop trigger if exists reject_admission_reservation_insert`)
                }

                await assertNoAdmissionRecords(userId)
            })

            it('propagates database failures', async () => {
                const jobId = randomUUID()
                const totalCount = 3
                const input = createAdmissionInput({ id: jobId, userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, totalCount)

                await database.run(
                    sql`
                        create trigger reject_admission_idempotency_key_insert
                        before insert on idempotency_keys
                        when new.resource_id = ${jobId}
                        begin
                            select raise(abort, 'synthetic admission idempotency key insert failure');
                        end
                    `.inlineParams(),
                )

                try {
                    await assert.rejects(
                        () => repository.admit(input),
                        /synthetic admission idempotency key insert failure/,
                    )
                } finally {
                    await database.run(sql`drop trigger if exists reject_admission_idempotency_key_insert`)
                }

                await assertNoAdmissionRecords(userId)
            })
        })

        describe('concurrency', () => {
            async function admitConcurrently(
                repository: D1VerificationJobAdmissionRepository,
                inputs: AdmitVerificationJobInput[],
            ): Promise<{ input: AdmitVerificationJobInput; result: JobAdmissionResult }[]> {
                const outcomes = await Promise.allSettled(
                    inputs.map(async input => ({ input, result: await repository.admit(input) })),
                )

                return outcomes.map(outcome => {
                    if (outcome.status === 'rejected') {
                        throw outcome.reason
                    }

                    return outcome.value
                })
            }

            it('prevents over-reservation', async () => {
                const balance = 5
                const totalCount = 3
                const firstInput = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const secondInput = createAdmissionInput({ id: randomUUID(), userId, totalCount })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, balance)

                const admissions = await admitConcurrently(repository, [firstInput, secondInput])
                const kinds = admissions.map(({ result }) => result.kind).sort()
                const winner = admissions.find(({ result }) => result.kind === 'admitted')

                assert.deepEqual(kinds, ['admitted', 'insufficient-funds'])
                assert.ok(winner)
                await assertSingleAdmission(winner.input)
                assert.deepEqual(await credits.getSummary(userId), {
                    balance,
                    reserved: totalCount,
                    available: balance - totalCount,
                })
            })

            it('handles concurrent identical admissions', async () => {
                const input = createAdmissionInput({ id: randomUUID(), userId, totalCount: 3 })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const admissions = await admitConcurrently(repository, [input, input])
                const results = admissions.map(({ result }) => result)
                const admitted = results.find(result => result.kind === 'admitted')
                const replay = results.find(result => result.kind === 'replay')

                assert.ok(admitted)
                assert.deepEqual(replay, { kind: 'replay', job: admitted.job })
                await assertSingleAdmission(input)
            })

            it('handles concurrent retries of one key with different job IDs', async () => {
                const firstInput = createAdmissionInput({ id: randomUUID(), userId, totalCount: 3 })
                const secondInput = { ...firstInput, id: randomUUID() }
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const admissions = await admitConcurrently(repository, [firstInput, secondInput])
                const winner = admissions.find(({ result }) => result.kind === 'admitted')
                const replay = admissions.find(({ result }) => result.kind === 'replay')

                assert.ok(winner && winner.result.kind === 'admitted')
                assert.deepEqual(replay?.result, { kind: 'replay', job: winner.result.job })
                await assertSingleAdmission(winner.input)
                assert.deepEqual(await credits.getSummary(userId), { balance: 10, reserved: 3, available: 7 })
            })

            it('handles concurrent conflicting admissions', async () => {
                const firstInput = createAdmissionInput({ id: randomUUID(), userId, totalCount: 3 })
                const secondInput = { ...firstInput, totalCount: 4, requestHash: 'b'.repeat(64) }
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const admissions = await admitConcurrently(repository, [firstInput, secondInput])
                const kinds = admissions.map(({ result }) => result.kind).sort()
                const winner = admissions.find(({ result }) => result.kind === 'admitted')

                assert.deepEqual(kinds, ['admitted', 'conflict'])
                assert.ok(winner)
                await assertSingleAdmission(winner.input)
            })
        })

        describe('validation and isolation', () => {
            async function assertRejectedBeforeAdmissionBatch(
                input: AdmitVerificationJobInput,
                description: string,
            ): Promise<void> {
                const repository = new D1VerificationJobAdmissionRepository(database)
                const batch = vi.spyOn(database, 'batchSql')

                try {
                    await assert.rejects(async () => repository.admit(input), `Expected rejection for ${description}`)
                    assert.equal(batch.mock.calls.length, 0, `Expected no admission batch for ${description}`)
                } finally {
                    batch.mockRestore()
                }
            }

            it('rejects invalid total counts', async () => {
                const credits = new D1CreditAccountsRepository(database)
                await credits.provision(userId, 10)
                const invalidTotalCounts = [
                    0,
                    -1,
                    1.5,
                    Number.NaN,
                    Number.POSITIVE_INFINITY,
                    Number.NEGATIVE_INFINITY,
                    Number.MAX_SAFE_INTEGER + 1,
                ]

                for (const totalCount of invalidTotalCounts) {
                    const input = createAdmissionInput({ id: randomUUID(), userId, totalCount })

                    await assertRejectedBeforeAdmissionBatch(input, `totalCount ${totalCount}`)
                }

                await assertNoAdmissionRecords(userId)
            })

            it('rejects blank IDs', async () => {
                const totalCount = 3
                const credits = new D1CreditAccountsRepository(database)
                await credits.provision(userId, totalCount)

                for (const blankId of ['', ' \t\n ']) {
                    const blankJobIdInput = createAdmissionInput({ id: blankId, userId, totalCount })
                    const blankUserIdInput = createAdmissionInput({ id: randomUUID(), userId: blankId, totalCount })

                    await assertRejectedBeforeAdmissionBatch(blankJobIdInput, `job ID ${JSON.stringify(blankId)}`)
                    await assertRejectedBeforeAdmissionBatch(blankUserIdInput, `user ID ${JSON.stringify(blankId)}`)
                    await assertNoAdmissionRecords(blankId)
                }

                await assertNoAdmissionRecords(userId)
            })

            it('rejects nonexistent users', async () => {
                const missingUserId = randomUUID()
                const input = createAdmissionInput({ id: randomUUID(), userId: missingUserId, totalCount: 3 })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await credits.provision(userId, 10)

                const result = await repository.admit(input)

                assert.deepEqual(result, { kind: 'insufficient-funds' })
                await assertNoAdmissionRecords(missingUserId)
                await assertNoAdmissionRecords(userId)
            })

            it('isolates users', async () => {
                const otherUserId = randomUUID()
                const firstInput = createAdmissionInput({ id: randomUUID(), userId, totalCount: 3 })
                const otherInput = {
                    ...firstInput,
                    id: randomUUID(),
                    userId: otherUserId,
                    totalCount: 4,
                    requestHash: 'b'.repeat(64),
                }
                const unaffordableInput = createAdmissionInput({
                    id: randomUUID(),
                    userId: otherUserId,
                    totalCount: 5,
                })
                const credits = new D1CreditAccountsRepository(database)
                const repository = new D1VerificationJobAdmissionRepository(database)
                await seedUser(otherUserId)

                try {
                    await credits.provision(userId, 10)
                    await credits.provision(otherUserId, 4)

                    const firstResult = await repository.admit(firstInput)
                    const deniedResult = await repository.admit(unaffordableInput)

                    assert.equal(firstResult.kind, 'admitted')
                    assert.deepEqual(deniedResult, { kind: 'insufficient-funds' })
                    await assertNoAdmissionRecords(otherUserId)

                    const otherResult = await repository.admit(otherInput)

                    assert.equal(otherResult.kind, 'admitted')
                    assert.equal(firstResult.job.userId, userId)
                    assert.equal(otherResult.job.userId, otherUserId)
                    await assertSingleAdmission(firstInput)
                    await assertSingleAdmission(otherInput)
                    assert.deepEqual(await credits.getSummary(userId), { balance: 10, reserved: 3, available: 7 })
                    assert.deepEqual(await credits.getSummary(otherUserId), { balance: 4, reserved: 4, available: 0 })
                } finally {
                    await database.run(sql`delete from users where id = ${otherUserId}`)
                }
            })
        })
    })
})
