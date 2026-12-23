import type { Context } from 'mocha';
import type { CustomTypesConfig } from 'pg';
import { Client, types } from 'pg';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

/**
 * The scope lab's tables, under names unlike the policy's, so the bindings are what connects them: a schema, a table
 * whose name needs quoting, and columns renamed. Each time is stored twice, as epoch milliseconds and as a
 * `timestamptz` within the same millisecond, for bindings to choose between. Then folders and documents, each keyed by
 * workspace and id.
 */
export const labSchema = `
CREATE SCHEMA lab;
CREATE TABLE lab."Item" (
    item_id bigint PRIMARY KEY,
    kind text,
    tags text[],
    lvl bigint,
    flag boolean,
    owner_id bigint,
    parent_id bigint,
    seen_ms bigint,
    seen_tz timestamptz,
    due_ms bigint,
    due_tz timestamptz
);
CREATE TABLE lab.label (item_id bigint NOT NULL, label text NOT NULL);
CREATE TABLE lab.access_grant (
    item_id bigint NOT NULL,
    subject_id bigint NOT NULL,
    until bigint,
    lvl bigint,
    until_tz timestamptz
);
CREATE TABLE lab.pinned (item_id bigint NOT NULL);
CREATE TABLE lab.by_owner (owner_id bigint NOT NULL);
CREATE TABLE lab.note (owner_id bigint NOT NULL, subject_id bigint NOT NULL, note text NOT NULL);
CREATE TABLE lab.member (item_id bigint NOT NULL, member bigint NOT NULL);
CREATE TABLE lab.folder (ws bigint, id bigint, open boolean, PRIMARY KEY (ws, id));
CREATE TABLE lab.doc (ws bigint, id bigint, folder_ws bigint, folder_id bigint, PRIMARY KEY (ws, id));
CREATE TABLE lab.doc_tag (ws bigint NOT NULL, id bigint NOT NULL, tag text NOT NULL);
`;

// A bigint is read as a number, as the gate takes it: every value here is a safe integer
const parsers: CustomTypesConfig = {
    getTypeParser: (id, format) => {
        const parser: unknown =
            id === types.builtins.INT8 ? Number : types.getTypeParser(id, format);
        return parser;
    },
};

/**
 * A database of the lab's tables for each test of the suite it's called in, and a client on it. A failed test's
 * database is kept.
 *
 * @returns Fixture, with `client`
 */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- mocha-chain's fixture type is inferred
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    // Built by the first suite to ask for it, and found on the server by every other
    const withTemplate = withDolly.before(async ({ dolly }) => ({
        template: await dolly.template(labSchema),
    }));
    const withClone = withTemplate.beforeEach(async ({ template }) => {
        const database = await template.clone();
        const client = new Client({ connectionString: database.url, types: parsers });
        await client.connect();
        return { database, client };
    });
    withClone.afterEach(async function (this: Context, { database, client }) {
        await client.end();
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
