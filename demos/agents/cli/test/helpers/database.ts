import type { Context } from 'mocha';
import { readFile } from 'node:fs/promises';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

const schema = await readFile(
    new URL(import.meta.resolve('@leyman/demo-openapi-database/schema.sql')),
    'utf8'
);

/**
 * A database of its own for each test of the suite it's called in, built from `schema.sql`. A failed test's is kept.
 *
 * @returns Fixture, with `database`
 */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- mocha-chain's fixture type is inferred
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    // Built by the first suite to ask for it, and found on the server by every other
    const withTemplate = withDolly.before(async ({ dolly }) => ({
        template: await dolly.template(schema),
    }));
    const withClone = withTemplate.beforeEach(async ({ template }) => ({
        database: await template.clone(),
    }));
    withClone.afterEach(function (this: Context, { database }) {
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
