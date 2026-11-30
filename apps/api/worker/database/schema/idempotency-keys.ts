import { integer, primaryKey, snakeCase, text } from 'drizzle-orm/sqlite-core'
import { users } from './users.ts'
import { sql } from 'drizzle-orm'

export const idempotencyKeys = snakeCase.table(
    'idempotency_keys',
    {
        userId: text()
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        scope: text().notNull(),
        key: text().notNull(),
        requestHash: text().notNull(),
        resourceId: text().notNull(),
        createdAt: integer({ mode: 'timestamp_ms' })
            .notNull()
            // language=SQLite prefix="SELECT 1 WHERE "
            .default(sql`(unixepoch('subsecond') * 1000)`),
    },
    table => [
        primaryKey({
            columns: [table.userId, table.scope, table.key],
        }),
    ],
)
