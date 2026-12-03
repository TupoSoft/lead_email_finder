import { check, index, integer, primaryKey, snakeCase, text } from 'drizzle-orm/sqlite-core'
import { verificationJobs } from './verification-jobs.ts'
import { VERIFICATION_JOB_ITEM_STATUSES } from '../../domain/entities/verification-job-item.ts'
import { sql } from 'drizzle-orm'

export const verificationJobItems = snakeCase.table(
    'verification_job_items',
    {
        id: text().notNull(),
        jobId: text()
            .notNull()
            .references(() => verificationJobs.id, { onDelete: 'cascade' }),
        email: text().notNull(),
        status: text({ enum: VERIFICATION_JOB_ITEM_STATUSES }).notNull().default('pending'),
        createdAt: integer({ mode: 'timestamp_ms' })
            .notNull()
            .default(
                // language=SQLite prefix="select 1 where "
                sql`
            (unixepoch('subsecond') * 1000)`,
            ),
        // language=SQLite prefix="select 1 where"
        updatedAt: integer({ mode: 'timestamp_ms' }).notNull().default(sql`
            (unixepoch('subsecond') * 1000)`),
    },
    table => [
        primaryKey({ columns: [table.id] }),
        index('verification_job_items_job_id_idx').on(table.jobId),
        check(
            'verification_job_item_status_valid',
            // language=SQLite prefix="select 1 where "
            sql`${table.status} in (${sql.join(
                VERIFICATION_JOB_ITEM_STATUSES.map(value => sql`${value}`),
                sql`, `,
            )})`.inlineParams(),
        ),
    ],
)
