import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * One row per note, each its owner's alone. The database makes the id and the time, so the defaults are in the
 * schema (and every test database) rather than in the app.
 */
export const notes = pgTable(
    'notes',
    {
        // Ordered by time (Postgres 18), so notes created at the same moment still list in the order they were made
        id: uuid().primaryKey().default(sql`uuidv7()`),
        // Who made it: the `sub` of their token, as the authorization server knows them
        owner: text().notNull(),
        title: text().notNull(),
        body: text().notNull(),
        // To the millisecond, which is all a JavaScript Date and the API keep: a page's cursor names a note by the time
        // the API returned, so the two must be equal
        // eslint-disable-next-line @typescript-eslint/no-magic-numbers -- Digits after the second
        createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
            .notNull()
            .defaultNow(),
    },
    // `listNotes` reads one owner's, newest first: this index, backwards. Declaring the columns descending instead would
    // have to say where nulls go as well, as an index only gives rows in order when that matches the query too:
    // https://www.postgresql.org/docs/current/indexes-ordering.html
    table => [index('notes_owner_created_at_id').on(table.owner, table.createdAt, table.id)]
);
