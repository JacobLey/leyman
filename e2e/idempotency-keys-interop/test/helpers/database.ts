import { createTableSql } from 'idempotency-keys/postgres';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

/**
 * A template of a database holding the library's default table, for the suite it's called in to clone.
 *
 * @returns Fixture, with `template`
 */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- mocha-chain's fixture type is inferred
export const withTemplate = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    // The library's own DDL
    return withDolly.before(async ({ dolly }) => ({
        template: await dolly.template(createTableSql()),
    }));
};
