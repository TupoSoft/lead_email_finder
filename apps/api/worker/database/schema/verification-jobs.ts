import { check, index, integer, primaryKey, snakeCase, text } from 'drizzle-orm/sqlite-core'
import { users } from './users.ts'
import { sql } from 'drizzle-orm'
import { VERIFICATION_JOB_STATUSES } from '../../domain/entities/verification-job.ts'

const statusValues = sql.join(
    VERIFICATION_JOB_STATUSES.map(status => sql`${status}`),
    sql`, `,
)

export const verificationJobs = snakeCase.table(
    'verification_jobs',
    {
        id: text().notNull(),
        userId: text()
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        status: text({
            enum: VERIFICATION_JOB_STATUSES,
        }).notNull(),
        totalCount: integer().notNull().default(0),
        processedCount: integer().notNull().default(0),
        billableCount: integer().notNull().default(0),
        inputObjectKey: text(),
        createdAt: integer({ mode: 'timestamp_ms' })
            .notNull()
            // language=SQLite prefix="SELECT 1 WHERE "
            .default(sql`(unixepoch('subsecond') * 1000)`),
        updatedAt: integer({ mode: 'timestamp_ms' })
            .notNull()
            // language=SQLite prefix="SELECT 1 WHERE "
            .default(sql`(unixepoch('subsecond') * 1000)`),
    },
    table => [
        primaryKey({ columns: [table.id] }),
        check(
            'verification_job_status_valid',
            // language=SQLite prefix="SELECT 1 WHERE "
            sql`
                ${table.status} in (${statusValues})`.inlineParams(),
        ),
        check(
            'verification_job_total_count_valid',
            // language=SQLite prefix="SELECT 1 WHERE "
            sql`
                typeof(${table.totalCount}) == 'integer'
                  and ${table.totalCount} between 0 and ${Number.MAX_SAFE_INTEGER}`.inlineParams(),
        ),
        check(
            'verification_job_progress_valid',
            // language=SQLite prefix="SELECT 1 WHERE "
            sql`
                typeof(${table.processedCount}) == 'integer'
                  and typeof(${table.billableCount}) == 'integer'
                  and ${table.processedCount} between 0 and ${table.totalCount}
                  and ${table.billableCount} between 0 and ${table.processedCount}`,
        ),
        index('verification_jobs_user_id_idx').on(table.userId),
    ],
)
