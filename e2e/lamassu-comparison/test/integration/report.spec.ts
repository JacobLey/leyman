import type { Context } from 'mocha';
import type { DocumentRow } from '@leyman/demo-lamassu-documents';
import type { Library, Report, Run } from '@leyman/e2e-lamassu-comparison';
import type { PolicyDocument } from 'lamassu';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPgDocuments, documentsPolicy } from '@leyman/demo-lamassu-documents';
import {
    caseIds,
    createReport,
    createSmallDataset,
    decideVisible,
    decideWithLamassu,
    documents,
    environmentOptions,
    lamassuLibrary,
    libraries,
    searchFetcher,
    users,
    writeReport,
} from '@leyman/e2e-lamassu-comparison';
import { expect } from '@leyman/expect';
import { createGate } from 'lamassu';
import { before, beforeEach, suite, test } from 'mocha-chain';
import { writePolicy } from '#internal/policy.js';
import { generateSchema, schemaFile } from '#test/zenstack-generate.js';

const options = {
    commit: 'abc',
    generatedAt: '2026-12-17T00:00:00.000Z',
    services: { openfga: null, cerbos: null },
    scale: 'small',
} as const;

/**
 * A library for testing the comparison itself.
 *
 * @param start - sets it up
 * @param service - the service it needs
 * @returns the library
 */
const fake = (start: Library['start'], service: Library['service'] = null): Library => ({
    name: 'fake',
    packageName: 'lamassu',
    with: [],
    setup: 'A fake.',
    service,
    start,
});

const noteOnly = async (): Promise<Run> => ({
    cases: Object.fromEntries(caseIds.map(id => [id, 'A note'])) as Run['cases'],
    close: async () => {},
});

suite('createReport', () => {
    // Only lamassu is asserted: its results are what we can guarantee, and another library's are the report's to show
    test("lamassu's results", async function (this: Context) {
        this.timeout(60_000);
        const report = await createReport({ ...options, libraries: [lamassuLibrary] });
        const { results, cells } = report.libraries[0]!;

        expect(results['raw-join']).to.deep.equal({
            returned: ['Workspace note 1'],
            filterReturned: ['Board minutes 1'],
        });
        expect(results['deny-fact']).to.deep.equal({
            loaderThrows: 'Error: legal_holds timed out',
            keyUnanswered: `LamassuLoaderError: Loader document.legalHold: didn't answer key {"id":${documents.held}} (null is an answer; a missing one fails closed)`,
            noSource:
                "LamassuUsageError: Missing sources for facts that deny rules read: resources.document.facts.legalHold. Without them the gate couldn't deny, so it refuses to start",
        });
        expect(results['beyond-one-answer']).to.deep.include({
            reached: 1500,
            isComplete: true,
            isInOrder: true,
        });
        const { pageSizes } = results['beyond-one-answer'] as { pageSizes: number[] };
        expect(Math.max(...pageSizes)).to.equal(100);
        expect(results.search).to.deep.include({ searches: 9, mismatches: 0 });
        expect(results['write-hides']).to.deep.equal({
            outcome: 'forbidden',
            checks: ['after:envelope'],
            folderAfter: 22,
        });
        // Queries per page and the time to decide are reported, never tested: only that they ran
        expect(cells.filter(({ text }) => text.startsWith('Failed'))).to.deep.equal([]);
        expect(cells.every(({ ran }) => ran)).to.equal(true);
    });

    // On the small dataset: the nightly comparison run is the one on the bench dataset, and fails on a mismatch there
    test('the command writes a report', async function (this: Context) {
        this.timeout(60_000);
        const directory = await mkdtemp(Path.join(tmpdir(), 'lamassu-comparison-'));
        // Without the services, whose libraries are then not run
        // eslint-disable-next-line n/no-process-env -- What the command reads
        const environment = { ...process.env };
        delete environment.OPENFGA_URL;
        delete environment.CERBOS_URL;
        await promisify(execFile)(process.execPath, [Path.resolve('bin.mjs')], {
            cwd: directory,
            env: { ...environment, COMPARISON_COMMIT: 'from-ci', COMPARISON_SCALE: 'small' },
        });
        const report = JSON.parse(
            await readFile(Path.join(directory, 'report/lamassu.json'), 'utf8')
        ) as Report;
        await rm(directory, { recursive: true });

        expect(report.commit).to.equal('from-ci');
        expect(report.settings).to.deep.include({
            smallDocuments: 1542,
            scaledDocuments: 1542,
            searchLimit: 20,
        });
        expect(report.libraries[0]!.results.search).to.deep.include({
            searches: 9,
            mismatches: 0,
        });
    });

    test('runs every library, with a cell for each row', async function (this: Context) {
        this.timeout(120_000);
        const report = await createReport(options);

        expect(report.commit).to.equal('abc');
        expect(report.rows.map(({ id }) => id)).to.deep.equal(caseIds);
        expect(report.libraries.map(({ name }) => name)).to.deep.equal(
            libraries.map(({ name }) => name)
        );
        for (const library of report.libraries) {
            expect(library.version).to.match(/^\d+\.\d+/v);
            expect(library.cells).to.have.lengthOf(report.rows.length);
        }
        const notRun = report.libraries.filter(({ ran }) => !ran);
        expect(notRun.map(({ name, server }) => [name, server])).to.deep.equal([
            ['Cerbos', null],
            ['OpenFGA', null],
        ]);
        for (const { cells } of notRun) {
            expect(cells[0]!.text).to.match(/^Not run: needs /v);
        }
        // The two that return no row for the hidden title ran the same join onto a visible one, which finds its row: a
        // join that never matched would read as a policy holding
        const joinOf = (name: string) =>
            report.libraries.find(library => library.name === name)!.results['raw-join'];
        expect(joinOf('Postgres RLS')).to.deep.include({ returnedVisible: ['Workspace note 2'] });
        expect(joinOf('ZenStack')).to.deep.include({ queryBuilderVisible: ['Workspace note 2'] });
    });

    test('a library failing to start is a result', async () => {
        const report = await createReport({
            ...options,
            libraries: [
                fake(async () => {
                    throw new Error('refused');
                }),
                fake(async () => {
                    throw 'text';
                }),
            ],
        });
        const [failing, throwing] = report.libraries;

        expect(failing!.results['raw-join']).to.deep.equal({ error: 'refused' });
        expect(failing!.cells).to.deep.equal(
            report.rows.map(() => ({ text: 'Failed: refused', ran: true }))
        );
        expect(throwing!.results['decide-50']).to.deep.equal({ error: 'text' });
    });

    test('a case that throws is a result, and a note is not run', async () => {
        let isClosed = false;
        const breaks = async (): Promise<never> => {
            throw new Error('broke');
        };
        const denies = async () => ({ text: 'Denies', result: { denied: true } });
        const report = await createReport({
            ...options,
            libraries: [
                fake(async () => {
                    const notes = await noteOnly();
                    return {
                        cases: { ...notes.cases, 'raw-join': breaks, 'deny-fact': denies },
                        close: async () => {
                            isClosed = true;
                        },
                    };
                }),
            ],
        });
        const [library] = report.libraries;

        expect(library!.cells.slice(0, 3)).to.deep.equal([
            { text: 'Failed: broke', ran: true },
            { text: 'Denies', ran: true },
            { text: 'A note', ran: false },
        ]);
        expect(library!.results).to.deep.equal({
            'raw-join': { error: 'broke' },
            'deny-fact': { denied: true },
        });
        expect(isClosed).to.equal(true);
    });

    suite('services', () => {
        const withServer = before(async () => {
            let status = 200;
            const server = createServer((request, response) => {
                response.statusCode = status;
                response.end(request.url);
            });
            await new Promise<void>(resolve => {
                server.listen(0, '127.0.0.1', resolve);
            });
            const { port } = server.address() as { port: number };
            return {
                server,
                url: `http://127.0.0.1:${port}`,
                respondWith: (code: number) => {
                    status = code;
                },
            };
        });
        withServer.after(async ({ server }) => {
            await new Promise(resolve => {
                server.close(resolve);
            });
        });

        withServer.test(
            'a service that answers is run, and named',
            async ({ url, respondWith }) => {
                respondWith(200);
                const report = await createReport({
                    ...options,
                    services: {
                        openfga: { url, image: 'openfga:test' },
                        cerbos: { url, image: 'cerbos:test' },
                    },
                    libraries: [fake(noteOnly, 'openfga'), fake(noteOnly, 'cerbos')],
                });

                expect(report.libraries.map(({ server, ran }) => [server, ran])).to.deep.equal([
                    ['openfga:test', true],
                    ['cerbos:test', true],
                ]);
            }
        );

        withServer.test(
            'a service that fails its health check stops the report',
            async ({ url, respondWith }) => {
                respondWith(503);
                await expect(
                    createReport({
                        ...options,
                        services: { openfga: { url, image: 'openfga:test' }, cerbos: null },
                        libraries: [],
                    })
                ).to.eventually.be.rejectedWith(`openfga isn't reachable at ${url}`);
            }
        );
    });

    test('a service that is down stops the report', async () => {
        await expect(
            createReport({
                ...options,
                services: { openfga: null, cerbos: { url: 'http://127.0.0.1:1', image: 'cerbos' } },
                libraries: [],
            })
        ).to.eventually.be.rejectedWith("cerbos isn't reachable at http://127.0.0.1:1");
    });

    /* eslint-disable n/no-process-env -- What it reads */
    suite('environment', () => {
        const names = [
            'COMPARISON_COMMIT',
            'COMPARISON_SCALE',
            'DATABASE_URL',
            'OPENFGA_URL',
            'OPENFGA_IMAGE',
            'CERBOS_URL',
            'CERBOS_IMAGE',
        ] as const;
        const withPrevious = beforeEach(() => ({
            previous: Object.fromEntries(names.map(name => [name, process.env[name]])),
        }));

        withPrevious.afterEach(({ previous }) => {
            for (const name of names) {
                if (previous[name] === undefined) {
                    Reflect.deleteProperty(process.env, name);
                } else {
                    process.env[name] = previous[name];
                }
            }
        });

        test('takes its commit and services from the environment', () => {
            process.env.COMPARISON_COMMIT = 'abc';
            process.env.OPENFGA_URL = 'https://openfga:8080';
            process.env.OPENFGA_IMAGE = 'openfga/openfga:v1';
            process.env.CERBOS_URL = 'https://cerbos:3592';
            delete process.env.CERBOS_IMAGE;
            const given = environmentOptions();
            delete process.env.COMPARISON_COMMIT;
            delete process.env.OPENFGA_URL;
            delete process.env.CERBOS_URL;
            const local = environmentOptions();

            expect(given).to.deep.include({
                commit: 'abc',
                scale: 'bench',
                services: {
                    openfga: { url: 'https://openfga:8080', image: 'openfga/openfga:v1' },
                    cerbos: { url: 'https://cerbos:3592', image: 'unknown' },
                },
            });
            expect(given.generatedAt).to.match(/^\d{4}-\d{2}-\d{2}T/v);
            expect(local).to.deep.include({
                commit: 'local',
                services: { openfga: null, cerbos: null },
            });
        });

        test('takes its dataset from the environment', () => {
            process.env.COMPARISON_SCALE = 'small';
            expect(environmentOptions().scale).to.equal('small');
            process.env.COMPARISON_SCALE = 'bench';
            expect(environmentOptions().scale).to.equal('bench');
            process.env.COMPARISON_SCALE = 'huge';
            expect(environmentOptions).to.throw(
                'COMPARISON_SCALE must be "bench" or "small", not "huge"'
            );
        });

        test('needs a Postgres server', async () => {
            delete process.env.DATABASE_URL;
            await expect(createReport({ ...options, libraries: [] })).to.eventually.be.rejectedWith(
                'Set DATABASE_URL to a Postgres server the comparison may create databases on'
            );
        });
    });
    /* eslint-enable n/no-process-env */

    test('writes the report to a file', async () => {
        const directory = await mkdtemp(Path.join(tmpdir(), 'lamassu-comparison-'));
        const path = Path.join(directory, 'nested', 'report.json');
        await writeReport(path, { ...options, libraries: [] });

        const report = JSON.parse(await readFile(path, 'utf8')) as { commit: string };
        expect(report.commit).to.equal('abc');
        await rm(directory, { recursive: true });
    });
});

suite('searchFetcher', () => {
    const withData = before(async function (this: Context) {
        this.timeout(30_000);
        return { dataset: await createSmallDataset() };
    });
    withData.after(async ({ dataset }) => {
        await dataset.database.drop();
    });

    withData.test('continues after the position it is given', async ({ dataset }) => {
        const { pool } = dataset.database;
        const gate = createGate(documentsPolicy, {
            principal: { kind: 'user', id: users.ada },
            now: 1_800_000_000_000,
            audit: () => {},
            sources: createPgDocuments(pool).sources,
        });
        const scope = await gate.scope('document', { views: ['envelope'] });
        const fetch = searchFetcher(async (text, values) => {
            const { rows } = await pool.query<DocumentRow>(text, [...values]);
            return rows;
        }, 'w1');
        const first = (await fetch({ scope, after: null, limit: 5, order: [] })) as unknown as {
            id: number;
            createdAt: number;
        }[];
        const next = (await fetch({
            scope,
            after: { id: first[4]!.id, createdAt: first[4]!.createdAt },
            limit: 5,
            order: [],
        })) as unknown as { id: number; createdAt: number }[];
        const { rows: expected } = await pool.query<{ id: number }>(
            `SELECT id FROM documents WHERE workspace_id = 1 AND archived_at IS NULL AND tsv @@ to_tsquery('simple', 'w1')
            AND id NOT IN (SELECT document_id FROM legal_holds) ORDER BY created_at DESC, id LIMIT 10`
        );

        expect([...first, ...next].map(({ id }) => id)).to.deep.equal(expected.map(({ id }) => id));
    });
});

suite('writePolicy', () => {
    test("reads as the demo's policy does", () => {
        // Its views are a copy of the demo's, kept by hand beside writes of its own
        const viewsOf = (policy: { readonly document: PolicyDocument }) =>
            Object.fromEntries(
                Object.entries(policy.document.resources).map(([name, resource]) => [
                    name,
                    resource.views,
                ])
            );
        expect(viewsOf(writePolicy)).to.deep.equal(viewsOf(documentsPolicy));
    });
});

suite('decideWithLamassu', () => {
    test('sees the rows the small policy allows', async () => {
        expect(await decideWithLamassu()).to.equal(decideVisible);
    });
});

suite('ZenStack schema', () => {
    test('is what the model generates', async function (this: Context) {
        this.timeout(30_000);
        const committed = await readFile(
            fileURLToPath(new URL(`../../${schemaFile}`, import.meta.url)),
            'utf8'
        );

        expect(await generateSchema()).to.equal(committed);
    });
});
