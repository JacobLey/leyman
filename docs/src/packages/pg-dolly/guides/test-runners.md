---
description: Using pg-dolly with mocha-chain, Mocha and Vitest - connect once per suite, clone per test, keep a failed test's database.
---

# Test runners

pg-dolly works with any test runner. The pattern is the same in each:

- Once per suite or file, call `connect()` and `template()`, and `close()` at the end. Every call for the same schema finds the same template on the server, so only the first builds it.
- For each test that needs a database, call `clone()` before it, and `keep()` after it if it failed.

## mocha-chain

With [mocha-chain](/packages/mocha-chain/), the clone is a typed fixture. A helper gives each test of the suites that call it a database:

```ts
// @filename: node.d.ts
declare module 'node:fs/promises' {
    export function readFile(path: URL, encoding: 'utf8'): Promise<string>;
}
// @filename: database.ts
// ---cut---
// test/helpers/database.ts
import { readFile } from 'node:fs/promises';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

const schema = await readFile(new URL('../../schema.sql', import.meta.url), 'utf8');

/**
 * A database of its own for each test of the suite it's called in. A failed test's is kept.
 */
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    const withClone = withDolly
        // Built by the first suite to ask for it, and found on the server by every other
        .before(async ({ dolly }) => ({ template: await dolly.template(schema) }))
        .beforeEach(async ({ template }) => ({ database: await template.clone() }));
    withClone.afterEach(function ({ database }) {
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
```

Every hook is inside `withDatabase()`, so it belongs to the suite that calls it. At the top level of the helper they would be root hooks of the first test file to import it: a process evaluates a module once, so with Mocha's `--parallel`, where a process runs several files, the other files' tests would have no database. A suite pays about 10 ms for a connection of its own, and the template is still built once: whichever process asks first builds it, and it stays on the server for the rest, and for later runs.

Each suite then builds on the database. With a schema whose trigger announces every new item (`pg_notify('item_added', NEW.name)`):

```ts
// @filename: database.ts
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

export const withDatabase = () =>
    before(async () => {
        const dolly = await PgDolly.connect();
        return { dolly, template: await dolly.template('') };
    }).beforeEach(async ({ template }) => ({ database: await template.clone() }));
// @filename: node.d.ts
declare module 'node:events' {
    export function once(emitter: unknown, event: string): Promise<unknown[]>;
}
// @filename: items.spec.ts
// ---cut---
// test/integration/items.spec.ts
import { once } from 'node:events';
import { expect } from 'chai';
import { suite } from 'mocha-chain';
import pg from 'pg';
import { withDatabase } from './database.js';

suite('Items', () => {
    const withPool = withDatabase().beforeEach(({ database }) => ({
        // A small pool: every test shares the server's `max_connections`
        pool: new pg.Pool({ connectionString: database.url, max: 2 }),
    }));
    withPool.afterEach(async ({ pool }) => {
        await pool.end();
    });

    withPool.test('Adds an item', async ({ pool }) => {
        await pool.query("INSERT INTO item (id, name) VALUES (1, 'dolly')");

        const { rows } = await pool.query('SELECT name FROM item');
        expect(rows).to.deep.equal([{ name: 'dolly' }]);
    });

    withPool.test('Announces each item added', async ({ database, pool }) => {
        const listener = new pg.Client({ connectionString: database.url });
        await listener.connect();
        await listener.query('LISTEN item_added');
        const announced = once(listener, 'notification');

        await pool.query("INSERT INTO item (id, name) VALUES (1, 'dolly')");

        const [notification] = (await announced) as [pg.Notification];
        expect(notification.payload).to.equal('dolly');
        await listener.end();
    });
});
```

The second test only works because the insert commits. In a transaction rolled back after the test, the notification would never be sent.

## Mocha

The same with Mocha's own hooks, sharing variables:

```ts
// @filename: node.d.ts
declare module 'node:fs/promises' {
    export function readFile(path: string, encoding: 'utf8'): Promise<string>;
}
// @filename: index.ts
// ---cut---
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, describe, it } from 'mocha';
import { type DollyDatabase, type DollyTemplate, PgDolly } from 'pg-dolly';

describe('Items', () => {
    let dolly: PgDolly;
    let template: DollyTemplate;
    let database: DollyDatabase;
    before(async () => {
        dolly = await PgDolly.connect();
        template = await dolly.template(await readFile('schema.sql', 'utf8'));
    });
    after(async () => {
        await dolly.close();
    });
    beforeEach(async () => {
        database = await template.clone();
    });
    afterEach(function () {
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });

    it('Adds an item', async () => {
        // Connect to `database.url`
    });
});
```

## Vitest

Vitest runs each file in its own worker, so `beforeAll` at the top of a file (or in a `setupFiles` file) connects once per file. Every file after the first reuses the template. `onTestFailed` keeps the database of a test that fails:

```ts
// @filename: node.d.ts
declare module 'node:fs/promises' {
    export function readFile(path: string, encoding: 'utf8'): Promise<string>;
}
// @filename: index.ts
// ---cut---
import { readFile } from 'node:fs/promises';
import { type DollyDatabase, type DollyTemplate, PgDolly } from 'pg-dolly';
import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';

let dolly: PgDolly;
let template: DollyTemplate;

beforeAll(async () => {
    dolly = await PgDolly.connect();
    template = await dolly.template(await readFile('schema.sql', 'utf8'));
});
afterAll(async () => {
    await dolly.close();
});

describe('Items', () => {
    let database: DollyDatabase;
    beforeEach(async ({ onTestFailed }) => {
        database = await template.clone();
        onTestFailed(() => {
            database.keep();
        });
    });

    test('Adds an item', async () => {
        // Connect to `database.url`
    });
});
```

With [vitest-chain](/packages/vitest-chain/), the clone is a typed fixture as in mocha-chain above.

## Disk space

A clone takes about 8 MB of disk, however small the schema, as it has Postgres's own catalogs. They are held until `close()`, so 100 tests that share one `PgDolly` take about 800 MB, which is memory when the server's data is on a `tmpfs`. Closing once per suite or file, as above, keeps that to one suite's.

In a long suite, drop each clone after its test. `drop()` leaves a clone that was kept, so it can follow every test:

```ts
import type { DollyDatabase } from 'pg-dolly';
import { afterEach } from 'mocha';

declare const database: DollyDatabase;
// ---cut---
afterEach(async function () {
    if (this.currentTest?.state === 'failed') {
        database.keep();
    }
    await database.drop();
});
```

A clone is also disposable, so `await using database = await template.clone()` drops it at the end of its block. Each drop takes a few milliseconds on a server with its [durability off](/packages/pg-dolly/guides/how-it-works#speed), and much longer on one without.
