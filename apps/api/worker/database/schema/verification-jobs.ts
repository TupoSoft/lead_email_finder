import { integer, primaryKey, snakeCase, text } from 'drizzle-orm/sqlite-core'
import { users } from './users.ts'
import { sql } from 'drizzle-orm'

export const verificationJobs = snakeCase.table(
    'verification_jobs',
    {
        id: text().notNull(),
        userId: text()
            .notNull()
            .references(() => users.id),
        status: text({
            enum: ['pending', 'queued', 'running', 'completed', 'failed', 'cancelled'],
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
    table => [primaryKey({ columns: [table.id] })],
)
