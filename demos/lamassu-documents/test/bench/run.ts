/* eslint-disable no-console -- A script: printing is its output */
// Pages the spike's personas through each lister on 250,000 documents and prints a Markdown table. Never in CI:
// `nx run @leyman/demo-lamassu-documents:bench -- [iterations]`
import { readFile } from 'node:fs/promises';
import OS from 'node:os';
import { performance } from 'node:perf_hooks';
import { Client, Pool } from 'pg';
import { countQueries, listers, markdownTable, measure } from '#test/bench/measure.js';

const defaultIterations = 10;

// The personas seed.sql makes, each one a different way to see documents
const personas = {
    '20001 admin of the big parent': 20_001,
    '20002 admin of a sub-org': 20_002,
    '20003 member of a large workspace': 20_003,
    '20004 holder of 60 shares': 20_004,
    '20005 admin of a recipient org': 20_005,
    '20006 holder of 5 folder shares': 20_006,
    '20007 member, sharee and admin': 20_007,
};

const iterationArg = process.argv.at(2) ?? String(defaultIterations);
const iterations = Number(iterationArg);
if (!Number.isSafeInteger(iterations) || iterations < 1) {
    throw new TypeError(`The iteration count must be a positive integer, not ${iterationArg}`);
}
// eslint-disable-next-line n/no-process-env -- The server to bench on, the one the tests use
const adminUrl = process.env.DATABASE_URL;
if (adminUrl === undefined) {
    throw new TypeError('Set DATABASE_URL to a server where the bench may create its database');
}
const database = 'lamassu_bench';
const url = new URL(adminUrl);
url.pathname = `/${database}`;

// (Re)creates the bench's database, never the one in DATABASE_URL
const admin = new Client({ connectionString: adminUrl });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${database}`);
const { rows: version } = await admin.query<{ server_version: string }>('SHOW server_version');
await admin.end();

const seeding = new Client({ connectionString: url.href });
await seeding.connect();
const started = performance.now();
for (const file of ['../../schema.sql', '../../test/bench/seed.sql']) {
    // One connection, so `setseed` holds for every `random()` after it
    await seeding.query(await readFile(new URL(file, import.meta.url), 'utf8'));
}
await seeding.end();
console.error(`Seeded ${database} in ${((performance.now() - started) / 1000).toFixed(1)} s`);

const pool = new Pool({ connectionString: url.href, max: 4 });
const queries = countQueries(pool);
const measurements = await measure({
    listers: listers(pool),
    now: 1_800_000_000_000,
    limit: 50,
    maxFetches: 20,
    maxPages: 10,
    personas,
    queries,
    iterations,
});
await pool.end();

// Both data modules list the same documents, page by page, in each order: anything else is a bug, not a timing
for (const persona of Object.keys(personas)) {
    const ids = (lister: string): string =>
        JSON.stringify(
            measurements.find(
                measurement => measurement.persona === persona && measurement.lister === lister
            )!.ids
        );
    for (const [pg, orm] of [
        ['pg (translator page)', 'Drizzle (translator where)'],
        ['pg, newest first', 'Drizzle, newest first'],
    ] as const) {
        if (ids(pg) !== ids(orm)) {
            throw new Error(`${pg} and ${orm} listed different documents for ${persona}`);
        }
    }
}

console.log(
    `${Temporal.Now.plainDateISO().toString()}, ${OS.cpus()[0]!.model}, Postgres ${version[0]!.server_version}, ${iterations} iterations\n`
);
console.log(markdownTable(measurements));
