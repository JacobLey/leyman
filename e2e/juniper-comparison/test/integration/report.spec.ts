import type { Context } from 'mocha';
import type { Library, Results } from '@leyman/e2e-juniper-comparison';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import {
    alternativeLibraries,
    cellsOf,
    createReport,
    environmentOptions,
    juniperLibrary,
    probeIds,
    samples,
    writeReport,
} from '@leyman/e2e-juniper-comparison';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';

const options = {
    commit: 'abc',
    generatedAt: '2026-12-10T00:00:00.000Z',
};

const passed = { user: null, pair: null, shape: null, tree: null };

/**
 * A library for testing the comparison itself, with juniper's types and probes.
 *
 * @param overrides - what to change
 * @returns the library
 */
const fake = (overrides: Partial<Library>): Library => ({
    ...juniperLibrary,
    name: 'fake',
    ...overrides,
});

suite('createReport', () => {
    // Only juniper is asserted: its results are what we can guarantee, and another library's are the report's to show
    test("juniper's results", async function (this: Context) {
        this.timeout(60_000);
        const { libraries } = await createReport({ ...options, libraries: [juniperLibrary] });
        const { bundle, ...results } = libraries[0]!.results;

        expect(results).to.deep.equal({
            jsonSchema: passed,
            strict: passed,
            schemaSamples: { wrong: [], unchecked: {} },
            typeSamples: { wrong: [], unchecked: {} },
            openApi30: {
                error: null,
                // OpenAPI 3.0 has no `prefixItems`, so a tuple's items can only be checked as a whole
                samples: { wrong: ['pair: the items swapped'], unchecked: {} },
            },
            probes: {
                wrongTypeKeyword: 'caught',
                misspelledKeyword: 'caught',
                annotationKeyword: 'caught',
                requiredMismatch: 'caught',
            },
        });
        // Sizes are documentation, never bounded
        expect(bundle).to.have.property('gzip').that.is.a('number');
        expect(bundle).to.have.property('minified').that.is.a('number');
    });

    test('runs every library, with a cell for each row', async function (this: Context) {
        this.timeout(60_000);
        const report = await createReport(options);

        expect(report.commit).to.equal('abc');
        expect(report.samples).to.deep.equal(samples);
        // The page shows each mistake's code beside its row
        expect(
            report.rows.map(({ probe }) => probe).filter(probe => probe !== undefined)
        ).to.deep.equal(probeIds);
        expect(report.libraries.map(({ name }) => name)).to.deep.equal(
            [juniperLibrary, ...alternativeLibraries].map(({ name }) => name)
        );
        for (const library of report.libraries) {
            expect(library.version).to.match(/^\d+\.\d+\.\d+/v);
            for (const { version } of library.with) {
                expect(version).to.match(/^\d+\.\d+\.\d+/v);
            }
            expect(library.cells).to.have.lengthOf(report.rows.length);
        }
    });

    test('the command writes a report', async function (this: Context) {
        this.timeout(60_000);
        const directory = await mkdtemp(Path.join(tmpdir(), 'juniper-comparison-'));
        await promisify(execFile)(process.execPath, [Path.resolve('bin.mjs')], {
            cwd: directory,
            // eslint-disable-next-line n/no-process-env -- What it reads
            env: { ...process.env, COMPARISON_COMMIT: 'from-ci' },
        });

        const report = JSON.parse(
            await readFile(Path.join(directory, 'report/juniper.json'), 'utf8')
        ) as { commit: string };
        expect(report.commit).to.equal('from-ci');
        await rm(directory, { recursive: true });
    });

    /* eslint-disable n/no-process-env -- What it reads */
    suite('environment', () => {
        const withPrevious = beforeEach(() => ({ previous: process.env.COMPARISON_COMMIT }));

        withPrevious.afterEach(({ previous }) => {
            if (previous === undefined) {
                delete process.env.COMPARISON_COMMIT;
            } else {
                process.env.COMPARISON_COMMIT = previous;
            }
        });

        test('takes its commit from the environment', () => {
            process.env.COMPARISON_COMMIT = 'abc';
            const { commit, generatedAt } = environmentOptions();
            delete process.env.COMPARISON_COMMIT;
            const { commit: local } = environmentOptions();

            expect(commit).to.equal('abc');
            expect(local).to.equal('local');
            expect(generatedAt).to.match(/^\d{4}-\d{2}-\d{2}T/v);
        });
    });

    /* eslint-enable n/no-process-env */

    test('writes the report to a file', async () => {
        const directory = await mkdtemp(Path.join(tmpdir(), 'juniper-comparison-'));
        const path = Path.join(directory, 'nested', 'report.json');
        await writeReport(path, { ...options, libraries: [] });

        const report = JSON.parse(await readFile(path, 'utf8')) as { commit: string };
        expect(report.commit).to.equal('abc');
        await rm(directory, { recursive: true });
    });

    test('a library that throws is a result', async function (this: Context) {
        this.timeout(30_000);
        const { libraries } = await createReport({
            ...options,
            libraries: [
                fake({
                    module: 'missing',
                    load: async () => ({
                        jsonSchema: () => {
                            throw new Error('unrepresentable');
                        },
                        openApi30: () => {
                            throw 'x'.repeat(400);
                        },
                    }),
                }),
            ],
        });
        const { jsonSchema, strict, schemaSamples, typeSamples, openApi30, bundle } =
            libraries[0]!.results;

        const unrepresentable = {
            user: 'unrepresentable',
            pair: 'unrepresentable',
            shape: 'unrepresentable',
            tree: 'unrepresentable',
        };
        expect(jsonSchema).to.deep.equal(unrepresentable);
        expect(strict).to.deep.equal(unrepresentable);
        expect(schemaSamples).to.deep.equal({ wrong: [], unchecked: unrepresentable });
        expect(typeSamples.wrong).to.deep.equal([]);
        expect(typeSamples.unchecked.user).to.match(/^Cannot find module/v);
        // A long message is cut short, so one can't swell the report
        const truncated = `${'x'.repeat(299)}…`;
        expect(openApi30).to.deep.equal({
            error: truncated,
            samples: {
                wrong: [],
                unchecked: { user: truncated, pair: truncated, shape: truncated, tree: truncated },
            },
        });
        expect(bundle).to.have.property('error').that.is.a('string');
    });

    test('an invalid OpenAPI document is a result', async function (this: Context) {
        this.timeout(30_000);
        const { libraries } = await createReport({
            ...options,
            libraries: [
                fake({
                    load: async () => ({
                        jsonSchema: () => ({ type: 'array', items: [{ type: 'string' }] }),
                        openApi30: () => ({
                            user: { type: ['string', 'null'] },
                            pair: { $ref: '#/nowhere' },
                            shape: { type: 'object' },
                        }),
                    }),
                }),
            ],
        });
        const { jsonSchema, openApi30 } = libraries[0]!.results;

        expect(jsonSchema.user).to.match(/^schema is invalid/v);
        expect(openApi30!.error).to.be.a('string');
        expect(openApi30!.samples.unchecked).to.have.keys('pair', 'tree');
        expect(openApi30!.samples.unchecked.tree).to.equal(
            'No schema at #/components/schemas/tree'
        );
    });

    test('a library without OpenAPI 3.0 output, or with broken probes', async function (this: Context) {
        this.timeout(30_000);
        const { libraries } = await createReport({
            ...options,
            libraries: [
                fake({
                    // Valid outside strict mode, which rejects a string keyword on a number
                    load: async () => ({ jsonSchema: () => ({ type: 'number', maxLength: 10 }) }),
                    probes: {
                        ...juniperLibrary.probes,
                        wrongTypeKeyword: { control: 'numberSchema(', mistake: 'numberSchema()' },
                        misspelledKeyword: { control: 'stringSchema()', mistake: 'stringSchema()' },
                        annotationKeyword: { cannot: 'no annotations' },
                    },
                }),
            ],
        });
        const { jsonSchema, strict, openApi30, probes } = libraries[0]!.results;

        expect(jsonSchema).to.deep.equal(passed);
        expect(strict.user).to.match(/^strict mode/v);
        expect(openApi30).to.equal(null);
        expect(probes.wrongTypeKeyword).to.have.property('broken').that.is.a('string');
        expect(probes.misspelledKeyword).to.equal('compiles');
        expect(probes.annotationKeyword).to.deep.equal({ cannot: 'no annotations' });
    });
});

suite('cellsOf', () => {
    const results: Results = {
        jsonSchema: passed,
        strict: passed,
        schemaSamples: { wrong: [], unchecked: {} },
        typeSamples: { wrong: [], unchecked: {} },
        openApi30: { error: null, samples: { wrong: ['pair: the items swapped'], unchecked: {} } },
        probes: {
            wrongTypeKeyword: 'caught',
            misspelledKeyword: 'caught',
            annotationKeyword: 'caught',
            requiredMismatch: 'caught',
        },
        bundle: { minified: 25_512, gzip: 8049 },
    };

    test("describes juniper's results", () => {
        expect(cellsOf(results).map(({ text }) => text)).to.deep.equal([
            'All 4 schemas',
            'All 4 schemas',
            'All 18 samples',
            'All 18 samples',
            'Valid',
            '17 of 18. Accepts pair: the items swapped.',
            'Compile error',
            'Compile error',
            'Compile error',
            'Compile error',
            '8.0 kB (25.5 kB minified)',
        ]);
    });

    test('describes other results', () => {
        expect(
            cellsOf({
                jsonSchema: { ...passed, pair: 'invalid' },
                strict: { ...passed, user: 'unknown format', tree: 'strict' },
                schemaSamples: { wrong: [], unchecked: { pair: 'invalid' } },
                typeSamples: {
                    wrong: ['user: an id without the usr_ prefix', 'tree: a leaf'],
                    unchecked: {},
                },
                openApi30: {
                    error: 'bad',
                    samples: {
                        wrong: [],
                        unchecked: { user: 'down', pair: 'down', shape: 'down', tree: 'down' },
                    },
                },
                probes: {
                    wrongTypeKeyword: 'compiles',
                    misspelledKeyword: { broken: 'oops' },
                    annotationKeyword: { cannot: 'no annotations' },
                    requiredMismatch: 'caught',
                },
                bundle: { error: 'failed' },
            }).map(({ text }) => text)
        ).to.deep.equal([
            '3 of 4. pair: invalid',
            '2 of 4. user: unknown format; tree: strict',
            '14 of 14 checked. 4 not checked: pair (invalid).',
            '16 of 18. Accepts user: an id without the usr_ prefix. Rejects tree: a leaf.',
            'Invalid: bad',
            '18 not checked: down.',
            'Compiles',
            'Probe broken: oops',
            "Can't be written: no annotations",
            'Compile error',
            'Failed: failed',
        ]);
        expect(
            cellsOf({
                ...results,
                openApi30: null,
                typeSamples: { wrong: [], unchecked: { user: 'a', tree: 'b' } },
            })
                .slice(3, 6)
                .map(({ text }) => text)
        ).to.deep.equal([
            '8 of 8 checked. 10 not checked: user (a); tree (b).',
            'No OpenAPI 3.0 output',
            'No OpenAPI 3.0 output',
        ]);
    });
});
