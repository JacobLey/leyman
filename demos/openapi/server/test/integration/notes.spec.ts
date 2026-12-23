import type { Note, NotesHandlers } from '@leyman/demo-openapi-server';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as fc from 'fast-check';
import { Pool } from 'pg';
import { NotesClient } from '@leyman/demo-openapi-client';
import {
    appConfigId,
    databaseId,
    drizzleHandlers,
    handlersId,
    notes,
    notesAppId,
    notesModule,
    NotesResponseError,
    staticTokensBinding,
} from '@leyman/demo-openapi-server';
import document from '@leyman/demo-openapi-spec/openapi.json' with { type: 'json' };
import { expect } from '@leyman/expect';
import { bind, createContainer } from 'haywire';
import { customSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { suite } from 'mocha-chain';
import { withDatabase } from '#test/helpers/database.js';
import { implementations } from '#test/helpers/implementations.js';
import { listen } from '#test/helpers/serve.js';
import { expectStatus } from '#test/helpers/status.js';

const token = 'secret-token';
// Another user's
const otherToken = 'other-token';
const tokens = [
    { token, subject: 'alice' },
    { token: otherToken, subject: 'bob' },
];
// Whose `token` is
const owner = 'alice';
// From the document, the contract clients and this server both follow
const newNote = customSchema<{ title: string; body: string }>(document.components.schemas.NewNote);
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/v;

/**
 * Lists every page, following each one's `nextCursor`.
 *
 * @param client - Whose notes
 * @param query - The same for every page
 * @param query.limit - How many notes a page has
 * @param query.q - What titles contain
 * @returns Each page's notes
 */
const listPages = async (
    client: NotesClient,
    query: { readonly limit: number; readonly q?: string }
): Promise<Note[][]> => {
    const pages: Note[][] = [];
    let cursor: string | undefined;
    do {
        const listed = await client.call('listNotes', { query: { ...query, cursor } });
        const { body } = expectStatus(listed, 200);
        pages.push(body.items);
        cursor = body.nextCursor;
    } while (cursor !== undefined);
    return pages;
};

// Black-box tests, through HTTP alone, so each server is held to the same expectations
for (const implementation of implementations) {
    suite(`Notes API on ${implementation.name}`, () => {
        /**
         * The server on its own database, with a client that has a token and one that doesn't.
         */
        const withServer = withDatabase().beforeEach(async ({ database }) => {
            // The test's own connection, to add and read rows directly
            const pool = new Pool({ connectionString: database.url, max: 1 });
            const served = await implementation.start({
                databaseUrl: database.url,
                authentication: { tokens },
            });
            return {
                pool,
                served,
                db: drizzle({ client: pool }),
                client: new NotesClient({ baseUrl: served.url, token }),
                other: new NotesClient({ baseUrl: served.url, token: otherToken }),
                anonymous: new NotesClient({ baseUrl: served.url }),
            };
        });
        withServer.afterEach(async ({ pool, served }) => {
            await served.close();
            await pool.end();
        });

        suite('createNote', () => {
            withServer.test('Adds a note', async ({ client }) => {
                const created = await client.call('createNote', {
                    body: { title: 'Dolly', body: 'A sheep' },
                });

                expect(created.status).to.equal(201);
                expect(created.body).to.include({ title: 'Dolly', body: 'A sheep' });
            });

            withServer.test(
                'Keeps any note the document allows as it was sent',
                async ({ client }) => {
                    // Text is where a server and a database disagree: Unicode, quotes, the limits of a length
                    await fc.assert(
                        fc.asyncProperty(makeArbitrary(newNote), async note => {
                            const created = await client.call('createNote', { body: note });

                            expect(created.status).to.equal(201);
                            expect(created.body).to.include(note);
                        }),
                        { numRuns: 25, seed: 42 }
                    );
                }
            );

            withServer.test('Adds it as the caller', async ({ client, db }) => {
                await client.call('createNote', { body: { title: 'Dolly', body: 'A sheep' } });

                const [row] = await db.select().from(notes);
                expect(row).to.include({ owner });
            });

            withServer.test(
                'Gives the note an id and a time, from the database',
                async ({ client }) => {
                    const { body } = await client.call('createNote', {
                        body: { title: 'Dolly', body: 'A sheep' },
                    });

                    expect(body).to.have.property('id').that.matches(uuid);
                    expect(body)
                        .to.have.property('createdAt')
                        .that.matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/v);
                }
            );

            withServer.test('Requires a token', async ({ anonymous }) => {
                const created = await anonymous.call('createNote', {
                    body: { title: 'Dolly', body: 'A sheep' },
                });

                expect(created).to.deep.include({ status: 401 });
            });

            // https://www.rfc-editor.org/rfc/rfc9110#section-11.4: any case, and one or more spaces
            withServer.test('Reads the bearer scheme in any case', async ({ served }) => {
                const statuses = await Promise.all(
                    [`bearer ${token}`, `BEARER  ${token}`].map(async authorization => {
                        const response = await fetch(`${served.url}/notes`, {
                            headers: { authorization },
                        });
                        return response.status;
                    })
                );

                expect(statuses).to.deep.equal([200, 200]);
            });

            withServer.test('Rejects a wrong token', async ({ served }) => {
                const client = new NotesClient({ baseUrl: served.url, token: 'wrong' });

                const created = await client.call('createNote', {
                    body: { title: 'Dolly', body: 'A sheep' },
                });

                expect(created.status).to.equal(401);
            });

            withServer.test('Says a wrong token is invalid', async ({ served }) => {
                const response = await fetch(`${served.url}/notes`, {
                    method: 'POST',
                    headers: { authorization: 'Bearer wrong' },
                });

                expect(response.status).to.equal(401);
                expect(response.headers.get('www-authenticate')).to.equal(
                    'Bearer error="invalid_token"'
                );
            });

            withServer.test('Asks for a bearer token', async ({ served }) => {
                const response = await fetch(`${served.url}/notes`, { method: 'POST' });

                expect(response.status).to.equal(401);
                expect(response.headers.get('www-authenticate')).to.equal('Bearer');
            });

            withServer.test('Checks the token before the body', async ({ anonymous }) => {
                const created = await anonymous.call('createNote', {
                    body: { title: '', body: 'A sheep' },
                });

                expect(created.status).to.equal(401);
            });

            withServer.test(
                'Stores nothing for a request it rejects',
                async ({ anonymous, db }) => {
                    await anonymous.call('createNote', {
                        body: { title: 'Dolly', body: 'A sheep' },
                    });

                    expect(await db.select().from(notes)).to.deep.equal([]);
                }
            );

            withServer.test('Rejects a body that breaks the schema', async ({ client }) => {
                const created = await client.call('createNote', {
                    body: { title: '', body: 'A sheep' },
                });

                expect(created).to.deep.include({ status: 400 });
            });

            withServer.test('Rejects properties the schema does not have', async ({ client }) => {
                const body = { title: 'Dolly', body: 'A sheep', id: 'mine' };

                const created = await client.call('createNote', { body });

                expect(created.status).to.equal(400);
            });

            withServer.test('Rejects a body that is not JSON', async ({ served }) => {
                const response = await fetch(`${served.url}/notes`, {
                    method: 'POST',
                    headers: {
                        authorization: `Bearer ${token}`,
                        'content-type': 'application/json',
                    },
                    body: '{',
                });

                expect(response.status).to.equal(400);
                expect(await response.json()).to.include({ message: 'body is not valid JSON' });
            });

            withServer.test('Accepts the media type in any case', async ({ served }) => {
                const response = await fetch(`${served.url}/notes`, {
                    method: 'POST',
                    headers: {
                        authorization: `Bearer ${token}`,
                        'content-type': 'Application/JSON',
                    },
                    body: JSON.stringify({ title: 'Dolly', body: 'A sheep' }),
                });

                expect(response.status).to.equal(201);
            });

            withServer.test('Rejects text Postgres cannot store', async ({ client, served }) => {
                const created = await client.call('createNote', {
                    body: { title: 'Dolly', body: 'A\0sheep' },
                });

                expect(created.status).to.equal(400);
                // Refused by validation, not by a failed insert
                expect(await served.close()).to.deep.equal([]);
            });

            withServer.test('Refuses a body larger than any note', async ({ client }) => {
                const created = await client.call('createNote', {
                    body: { title: 'Dolly', body: 'A sheep'.repeat(20_000) },
                });

                expect(created.status).to.equal(413);
            });

            withServer.test('Refuses a large body sent in chunks', async ({ served }) => {
                const chunk = Buffer.from(' '.repeat(64 * 1024));
                // Node needs `duplex` to send a stream, which the DOM's `RequestInit` doesn't have
                const init: RequestInit & { readonly duplex: 'half' } = {
                    method: 'POST',
                    headers: {
                        authorization: `Bearer ${token}`,
                        'content-type': 'application/json',
                    },
                    // A stream has no length, so the server counts what it reads
                    body: new ReadableStream({
                        start: controller => {
                            controller.enqueue(chunk);
                            controller.enqueue(chunk);
                            controller.enqueue(chunk);
                            controller.close();
                        },
                    }),
                    duplex: 'half',
                };
                const response = await fetch(`${served.url}/notes`, init);

                expect(response.status).to.equal(413);
            });

            withServer.test('Checks the token before the size', async ({ anonymous }) => {
                const created = await anonymous.call('createNote', {
                    body: { title: 'Dolly', body: 'A sheep'.repeat(20_000) },
                });

                expect(created.status).to.equal(401);
            });

            withServer.test('Rejects a body of another type', async ({ served }) => {
                const response = await fetch(`${served.url}/notes`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${token}` },
                    body: Buffer.from('{}'),
                });

                expect(response.status).to.equal(400);
                expect(await response.json()).to.include({
                    message: 'body must be application/json',
                });
            });
        });

        suite('getNote', () => {
            withServer.test('Reads a note', async ({ client }) => {
                const { body: note } = expectStatus(
                    await client.call('createNote', { body: { title: 'Dolly', body: 'A sheep' } }),
                    201
                );

                const read = await client.call('getNote', { path: { noteId: note.id } });

                expect(read).to.deep.equal({ status: 200, body: note });
            });

            withServer.test(
                "Answers 404 for another user's note, as if it did not exist",
                async ({ client, other }) => {
                    const { body: note } = expectStatus(
                        await client.call('createNote', {
                            body: { title: 'Dolly', body: 'A sheep' },
                        }),
                        201
                    );

                    const read = await other.call('getNote', { path: { noteId: note.id } });

                    expect(read.status).to.equal(404);
                }
            );

            withServer.test('Answers 404 for a note that does not exist', async ({ client }) => {
                const read = await client.call('getNote', {
                    path: { noteId: '00000000-0000-4000-8000-000000000000' },
                });

                expect(read.status).to.equal(404);
            });

            withServer.test('Rejects an id that is not a UUID', async ({ client }) => {
                const read = await client.call('getNote', { path: { noteId: 'dolly' } });

                expect(read.status).to.equal(400);
            });

            withServer.test(
                'Rejects a UUID URN, which is not a UUID string',
                async ({ client }) => {
                    const read = await client.call('getNote', {
                        path: { noteId: 'urn:uuid:00000000-0000-4000-8000-000000000000' },
                    });

                    expect(read.status).to.equal(400);
                }
            );

            withServer.test('Accepts a UUID in upper case', async ({ client }) => {
                const read = await client.call('getNote', {
                    path: { noteId: '00000000-0000-4000-8000-00000000000A' },
                });

                expect(read.status).to.equal(404);
            });
        });

        suite('listNotes', () => {
            withServer.test('Lists nothing on an empty database', async ({ client }) => {
                expect(await client.call('listNotes', {})).to.deep.equal({
                    status: 200,
                    body: { items: [] },
                });
            });

            withServer.test(
                'Lists notes made at the same moment newest first too',
                async ({ client, db }) => {
                    // One statement, so one transaction: every row gets the same `now()`
                    await db.insert(notes).values([
                        { owner, title: 'First', body: '' },
                        { owner, title: 'Second', body: '' },
                        { owner, title: 'Third', body: '' },
                    ]);

                    const { body } = expectStatus(await client.call('listNotes', {}), 200);

                    expect(body.items.map(({ title }) => title)).to.deep.equal([
                        'Third',
                        'Second',
                        'First',
                    ]);
                }
            );

            withServer.test("Lists only the caller's notes", async ({ client, other }) => {
                await client.call('createNote', { body: { title: 'Dolly', body: '' } });
                await other.call('createNote', { body: { title: 'Polly', body: '' } });

                const mine = expectStatus(await client.call('listNotes', {}), 200);
                const theirs = expectStatus(
                    await other.call('listNotes', { query: { q: 'olly' } }),
                    200
                );

                expect(mine.body.items.map(({ title }) => title)).to.deep.equal(['Dolly']);
                expect(theirs.body.items.map(({ title }) => title)).to.deep.equal(['Polly']);
            });

            withServer.test(
                'Pages through notes made at the same moment, each once',
                async ({ client, db }) => {
                    // One statement, so every row gets the same `now()`, and only its id tells it from the others
                    await db.insert(notes).values(
                        Array.from({ length: 25 }, (_, index) => ({
                            owner,
                            title: `Note ${index}`,
                            body: '',
                        }))
                    );

                    const pages = await listPages(client, { limit: 10 });

                    expect(pages.map(({ length }) => length)).to.deep.equal([10, 10, 5]);
                    expect(pages.flat().map(({ title }) => title)).to.deep.equal(
                        Array.from({ length: 25 }, (_, index) => `Note ${24 - index}`)
                    );
                }
            );

            withServer.test('Pages from a time and an id, not a count', async ({ client, db }) => {
                const add = async (title: string): Promise<void> => {
                    await client.call('createNote', { body: { title, body: '' } });
                };
                await add('First');
                await add('Second');
                await add('Third');
                const { body: page } = expectStatus(
                    await client.call('listNotes', { query: { limit: 2 } }),
                    200
                );

                // The note the cursor names goes, and a newer one comes
                await db.delete(notes).where(eq(notes.title, 'Second'));
                await add('Fourth');

                const { body: next } = expectStatus(
                    await client.call('listNotes', { query: { cursor: page.nextCursor! } }),
                    200
                );
                expect(page.items.map(({ title }) => title)).to.deep.equal(['Third', 'Second']);
                expect(next.items.map(({ title }) => title)).to.deep.equal(['First']);
            });

            withServer.test(
                "Lists only the caller's notes after another's cursor",
                async ({ client, other }) => {
                    await client.call('createNote', { body: { title: 'Dolly', body: '' } });
                    await other.call('createNote', { body: { title: 'Polly', body: '' } });
                    await other.call('createNote', { body: { title: 'Molly', body: '' } });
                    const theirs = expectStatus(
                        await other.call('listNotes', { query: { limit: 1 } }),
                        200
                    );

                    const mine = expectStatus(
                        await client.call('listNotes', {
                            query: { cursor: theirs.body.nextCursor! },
                        }),
                        200
                    );

                    expect(mine.body.items.map(({ title }) => title)).to.deep.equal(['Dolly']);
                }
            );

            withServer.test('Rejects a cursor it did not give', async ({ client }) => {
                const id = '00000000-0000-4000-8000-000000000000';
                const encoded = (text: string): string =>
                    Buffer.from(text).toBase64({ alphabet: 'base64url', omitPadding: true });
                const cursors = [
                    '',
                    'not base64url!',
                    'a',
                    encoded('dolly'),
                    encoded(`1767225600000.${id}0`),
                    encoded(`1767225600000.${id}\n`),
                    encoded(`-1.${id}`),
                    // Later than either language can say
                    encoded(`${'9'.repeat(20)}.${id}`),
                ];

                const answers = await Promise.all(
                    cursors.map(async cursor => client.call('listNotes', { query: { cursor } }))
                );

                for (const answer of answers) {
                    expect(expectStatus(answer, 400).body).to.include({ code: 'invalid_request' });
                }
            });

            withServer.test('Requires a token', async ({ anonymous }) => {
                const listed = await anonymous.call('listNotes', {});

                expect(listed.status).to.equal(401);
            });

            withServer.test('Rejects a limit out of range', async ({ client }) => {
                const listed = await client.call('listNotes', { query: { limit: 0 } });

                expect(listed.status).to.equal(400);
            });

            withServer.test('Matches % and _ in q as themselves', async ({ client, db }) => {
                await db.insert(notes).values([
                    { owner, title: '100% wool', body: '' },
                    { owner, title: 'snake_case', body: '' },
                    { owner, title: 'Sheep', body: '' },
                ]);

                const titles = async (q: string): Promise<string[]> => {
                    const { body } = expectStatus(
                        await client.call('listNotes', { query: { q } }),
                        200
                    );
                    return body.items.map(({ title }) => title);
                };

                expect(await titles('%')).to.deep.equal(['100% wool']);
                expect(await titles('_')).to.deep.equal(['snake_case']);
            });

            withServer.test('Rejects an empty q', async ({ client }) => {
                const listed = await client.call('listNotes', { query: { q: '' } });

                expect(listed.status).to.equal(400);
            });

            withServer.test('Rejects a limit that is not a number', async ({ served }) => {
                const response = await fetch(`${served.url}/notes?limit=many`, {
                    headers: { authorization: `Bearer ${token}` },
                });

                expect(response.status).to.equal(400);
            });

            withServer.test(
                'Rejects query parameters the spec does not have',
                async ({ served }) => {
                    const response = await fetch(`${served.url}/notes?offset=10`, {
                        headers: { authorization: `Bearer ${token}` },
                    });

                    expect(response.status).to.equal(400);
                }
            );

            // https://url.spec.whatwg.org/#urlencoded-parsing: pairs are split on & alone
            withServer.test('Reads a ; as part of the value', async ({ served }) => {
                const response = await fetch(`${served.url}/notes?limit=1;x=1`, {
                    headers: { authorization: `Bearer ${token}` },
                });

                expect(response.status).to.equal(400);
                expect(await response.json()).to.include({ code: 'invalid_request' });
            });

            // https://url.spec.whatwg.org/#percent-decode: a % without two hex digits after it is kept as it is
            withServer.test('Reads a % that is not an escape as itself', async ({ served, db }) => {
                await db.insert(notes).values([
                    { owner, title: '100%zz wool', body: '' },
                    { owner, title: 'Sheep', body: '' },
                ]);

                const response = await fetch(`${served.url}/notes?q=%zz+wool`, {
                    headers: { authorization: `Bearer ${token}` },
                });

                expect(response.status).to.equal(200);
                const { items } = (await response.json()) as {
                    items: { title: string }[];
                };
                expect(items.map(({ title }) => title)).to.deep.equal(['100%zz wool']);
            });

            // https://url.spec.whatwg.org/#urlencoded-parsing: bytes that aren't UTF-8 are read as U+FFFD
            withServer.test(
                'Reads an escape that is not UTF-8 as U+FFFD',
                async ({ served, db }) => {
                    await db.insert(notes).values([
                        { owner, title: '\u{FFFD} wool', body: '' },
                        { owner, title: '%ff wool', body: '' },
                    ]);

                    const response = await fetch(`${served.url}/notes?q=%ff+wool`, {
                        headers: { authorization: `Bearer ${token}` },
                    });

                    expect(response.status).to.equal(200);
                    const { items } = (await response.json()) as {
                        items: { title: string }[];
                    };
                    expect(items.map(({ title }) => title)).to.deep.equal(['\u{FFFD} wool']);
                }
            );

            withServer.test('Reads the first of a repeated parameter', async ({ served, db }) => {
                await db.insert(notes).values([
                    { owner, title: 'Dolly', body: '' },
                    { owner, title: 'Sheep', body: '' },
                ]);

                const response = await fetch(`${served.url}/notes?limit=1&limit=2`, {
                    headers: { authorization: `Bearer ${token}` },
                });

                expect(response.status).to.equal(200);
                expect(await response.json())
                    .to.have.property('items')
                    .with.length(1);
            });

            withServer.test('Ignores a query parameter without a name', async ({ served, db }) => {
                await db.insert(notes).values([
                    { owner, title: 'Dolly', body: '' },
                    { owner, title: 'Sheep', body: '' },
                ]);

                const response = await fetch(`${served.url}/notes?=x&limit=1`, {
                    headers: { authorization: `Bearer ${token}` },
                });

                expect(response.status).to.equal(200);
                expect(await response.json())
                    .to.have.property('items')
                    .with.length(1);
            });

            // A suite of their own, as the hook runs before every test of the suite it's in
            suite('With notes', () => {
                /**
                 * Notes added straight to the database, a minute apart, so their order is known.
                 */
                const withNotes = withServer.beforeEach(async ({ db }) => {
                    const rows = await db
                        .insert(notes)
                        .values(
                            Array.from({ length: 25 }, (_, index) => ({
                                owner,
                                title: `Note ${index}`,
                                body: '',
                                createdAt: sql`timestamptz '2026-01-01T00:00:00Z' + ${index} * interval '1 minute'`,
                            }))
                        )
                        .returning();
                    return { rows };
                });

                withNotes.test('Lists the newest first', async ({ client }) => {
                    const { body } = expectStatus(
                        await client.call('listNotes', { query: { limit: 3 } }),
                        200
                    );

                    expect(body.items.map(({ title }) => title)).to.deep.equal([
                        'Note 24',
                        'Note 23',
                        'Note 22',
                    ]);
                });

                withNotes.test('Lists only titles containing q', async ({ client }) => {
                    const { body } = expectStatus(
                        await client.call('listNotes', { query: { q: 'note 2' } }),
                        200
                    );

                    expect(body.items.map(({ title }) => title)).to.deep.equal([
                        'Note 24',
                        'Note 23',
                        'Note 22',
                        'Note 21',
                        'Note 20',
                        'Note 2',
                    ]);
                });

                withNotes.test('Pages through titles containing q', async ({ client }) => {
                    const pages = await listPages(client, { q: 'note 2', limit: 4 });

                    expect(pages.map(page => page.map(({ title }) => title))).to.deep.equal([
                        ['Note 24', 'Note 23', 'Note 22', 'Note 21'],
                        ['Note 20', 'Note 2'],
                    ]);
                });

                withNotes.test('Has no page after a last one that is full', async ({ client }) => {
                    const pages = await listPages(client, { limit: 5 });

                    expect(pages.map(({ length }) => length)).to.deep.equal([5, 5, 5, 5, 5]);
                });

                withNotes.test('Lists 20 by default, as the spec says', async ({ client }) => {
                    const { body } = expectStatus(await client.call('listNotes', {}), 200);

                    expect(body.items).to.have.length(20);
                });
            });
        });

        withServer.test('Answers 404 for a path the spec does not have', async ({ served }) => {
            const response = await fetch(`${served.url}/sheep`);

            expect(response.status).to.equal(404);
            expect(await response.json()).to.include({ code: 'not_found' });
        });

        withServer.test('Answers 405 for a method the path does not have', async ({ served }) => {
            const response = await fetch(`${served.url}/notes`, { method: 'DELETE' });

            expect(response.status).to.equal(405);
            expect(response.headers.get('allow')).to.equal('GET, HEAD, POST');
        });
    });
}

// Tests of what only the TypeScript server's internals can set up: handlers swapped in through haywire
suite('Notes API on TypeScript alone', () => {
    suite('Responses', () => {
        /**
         * The app with handlers that break the spec, swapped in one binding at a time.
         *
         * @returns The app, served, and the errors it reported
         */
        const withHandlers = withDatabase().beforeEach(async ({ database }) => {
            const pool = new Pool({ connectionString: database.url, max: 2 });
            const db = drizzle({ client: pool });
            const errors: Error[] = [];
            const serveWith = async (handlers: Partial<NotesHandlers>) => {
                const app = createContainer(
                    notesModule
                        .addBinding(bind(databaseId).withInstance(db))
                        .addBinding(staticTokensBinding(tokens))
                        .addBinding(
                            bind(appConfigId).withInstance({
                                onError: error => {
                                    errors.push(error);
                                },
                            })
                        )
                        .replaceBinding(
                            bind(handlersId).withInstance({ ...drizzleHandlers(db), ...handlers })
                        )
                ).get(notesAppId);
                return listen(app);
            };
            return { pool, errors, serveWith, closing: [] as (() => Promise<void>)[] };
        });
        withHandlers.afterEach(async ({ pool, closing }) => {
            await Promise.all(closing.map(async close => close()));
            await pool.end();
        });

        withHandlers.test(
            'Never sends a body that breaks the schema',
            async ({ serveWith, closing, errors }) => {
                const served = await serveWith({
                    getNote: async () => ({
                        status: 200,
                        body: { id: 'not-a-uuid', title: '', body: '', createdAt: '' },
                    }),
                });
                closing.push(served.close);

                const response = await fetch(
                    `${served.url}/notes/00000000-0000-4000-8000-000000000000`,
                    { headers: { authorization: `Bearer ${token}` } }
                );

                expect(response.status).to.equal(500);
                expect(errors[0]).to.be.instanceOf(NotesResponseError);
            }
        );

        withHandlers.test(
            'Never sends a status the spec does not document',
            async ({ serveWith, closing, errors }) => {
                const served = await serveWith({
                    getNote: async () =>
                        ({ status: 418, body: { code: 'teapot', message: '' } }) as never,
                });
                closing.push(served.close);

                const response = await fetch(
                    `${served.url}/notes/00000000-0000-4000-8000-000000000000`,
                    { headers: { authorization: `Bearer ${token}` } }
                );

                expect(response.status).to.equal(500);
                expect(errors[0]).to.include({ status: 418 });
            }
        );

        withHandlers.test(
            'Reports a handler that throws',
            async ({ serveWith, closing, errors }) => {
                const failure = new Error('Database is down');
                const served = await serveWith({
                    getNote: async () => {
                        throw failure;
                    },
                });
                closing.push(served.close);

                const response = await fetch(
                    `${served.url}/notes/00000000-0000-4000-8000-000000000000`,
                    { headers: { authorization: `Bearer ${token}` } }
                );

                expect(response.status).to.equal(500);
                expect(errors).to.deep.equal([failure]);
            }
        );
    });
});
