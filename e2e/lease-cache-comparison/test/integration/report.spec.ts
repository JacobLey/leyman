import type { Context } from 'mocha';
import type { CacheInstance, Library, Results } from '@leyman/e2e-lease-cache-comparison';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { Redis } from 'ioredis';
import {
    alternativeLibraries,
    assertReachable,
    cellsOf,
    createReport,
    environmentOptions,
    leaseCacheLibrary,
    leaseCacheTiming,
    unreachableUrl,
    valkeyUrl,
    writeReport,
} from '@leyman/e2e-lease-cache-comparison';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';

const options = {
    commit: 'abc',
    generatedAt: '2026-12-10T00:00:00.000Z',
};

/**
 * A library for testing the comparison itself, with no Valkey behind it.
 *
 * @param connect - sets up an instance
 * @returns the library
 */
const fake = (connect: Library['connect']): Library => ({
    name: 'fake',
    packageName: 'lease-cache',
    with: [],
    unavailableOption: null,
    connect,
});

const never = async <T>(): Promise<T> => new Promise<T>(() => {});

suite('createReport', () => {
    // Only lease-cache is asserted: its results are what we can guarantee, and another library's are the report's
    // to show
    test("lease-cache's results", async function (this: Context) {
        this.timeout(30_000);
        const { libraries } = await createReport({ ...options, libraries: [leaseCacheLibrary] });
        const { stampede, invalidation, crash, unavailable, commands } = libraries[0]!.results;

        expect(stampede).to.deep.equal({ loads: 1, reads: 20, returned: 20 });
        expect(invalidation).to.deep.equal({ inFlightRead: 'old', nextRead: 'new' });
        // The next read loads only once the crashed read's lease has run out. Valkey keeps the lease's expiry in whole
        // milliseconds of its own clock, hence the margin. Only a lower bound, which a slow runner can't break
        expect(crash).to.have.property('cached', true);
        expect(crash)
            .to.have.property('loadDelayMs')
            .that.is.at.least(leaseCacheTiming.leaseMs - leaseCacheTiming.pollMs);
        expect(unavailable).to.deep.include({
            read: { outcome: 'resolved', value: 'loaded' },
            loads: 1,
        });
        expect(unavailable).to.have.nested.property('invalidate.outcome', 'rejected');
        // Two scripts for a miss (read or lease, then fill), one for a hit (read)
        expect(commands).to.deep.equal({ miss: 7, hit: 3 });
    });

    test('runs every library, with a cell for each row', async function (this: Context) {
        this.timeout(60_000);
        const report = await createReport(options);

        expect(report.commit).to.equal('abc');
        expect(report.settings).to.deep.include({
            instances: 5,
            readsPerInstance: 4,
            leaseMs: 500,
            stampedeLeaseMs: 10_000,
            stallMs: 5000,
        });
        expect(report.libraries.map(({ unavailableOption }) => unavailableOption)).to.deep.equal(
            [leaseCacheLibrary, ...alternativeLibraries].map(
                ({ unavailableOption }) => unavailableOption
            )
        );
        expect(report.libraries.map(({ name }) => name)).to.deep.equal(
            [leaseCacheLibrary, ...alternativeLibraries].map(({ name }) => name)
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
        const directory = await mkdtemp(Path.join(tmpdir(), 'lease-cache-comparison-'));
        await promisify(execFile)(process.execPath, [Path.resolve('bin.mjs')], {
            cwd: directory,
            // eslint-disable-next-line n/no-process-env -- What it reads
            env: { ...process.env, COMPARISON_COMMIT: 'from-ci' },
        });

        const report = JSON.parse(
            await readFile(Path.join(directory, 'report/lease-cache.json'), 'utf8')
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
        const directory = await mkdtemp(Path.join(tmpdir(), 'lease-cache-comparison-'));
        const path = Path.join(directory, 'nested', 'report.json');
        await writeReport(path, { ...options, libraries: [] });

        const report = JSON.parse(await readFile(path, 'utf8')) as { commit: string };
        expect(report.commit).to.equal('abc');
        await rm(directory, { recursive: true });
    });

    test('a library failing to connect is a result', async () => {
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

        expect(failing!.results.stampede).to.deep.equal({ error: 'refused' });
        expect(failing!.cells).to.deep.equal(report.rows.map(() => ({ text: 'Failed: refused' })));
        expect(throwing!.results.commands).to.deep.equal({ error: 'text' });
    });

    test('a library that never settles is a result', async function (this: Context) {
        this.timeout(10_000);
        const stalling: CacheInstance = {
            get: never,
            invalidate: never,
            close: async () => {},
        };
        const { libraries } = await createReport({
            ...options,
            libraries: [fake(async () => stalling)],
            stallMs: 20,
        });
        const { stampede, invalidation, crash, unavailable, commands } = libraries[0]!.results;

        expect(stampede).to.deep.equal({ loads: 0, reads: 20, returned: 0 });
        expect(invalidation).to.deep.equal({ error: 'Stalled for more than 20 ms' });
        expect(crash).to.deep.equal({ error: 'Stalled for more than 20 ms' });
        expect(unavailable).to.deep.equal({
            read: { outcome: 'stalled', afterMs: 20 },
            loads: 0,
            invalidate: { outcome: 'stalled', afterMs: 20 },
        });
        expect(commands).to.deep.equal({ error: 'Stalled for more than 20 ms' });
    });

    test('a library that caches nothing is a result', async () => {
        const { libraries } = await createReport({
            ...options,
            libraries: [
                fake(async ({ url, name }) => {
                    // Named, so its commands can be counted
                    const connection = new Redis(url, {
                        connectionName: name,
                        lazyConnect: true,
                        retryStrategy: () => null,
                    });
                    connection.on('error', () => {});
                    // Fails in the scenario without Valkey, which a library may leave to its first command
                    await Promise.allSettled([connection.connect()]);
                    return {
                        get: async (_key, load) => load(),
                        invalidate: async () => {},
                        close: async () => {
                            connection.disconnect();
                        },
                    };
                }),
            ],
            stallMs: 1000,
        });
        const { stampede, crash, commands } = libraries[0]!.results;

        expect(stampede).to.deep.equal({ loads: 20, reads: 20, returned: 20 });
        expect(crash).to.have.property('cached', false);
        expect(commands).to.deep.equal({ error: 'Loaded a value it had just cached' });
    });

    test('a library that uses no named connection has no command count', async () => {
        const values = new Map<string, string>();
        const memory: CacheInstance = {
            get: async (key, load) => {
                const value = values.get(key) ?? (await load());
                values.set(key, value);
                return value;
            },
            invalidate: async key => {
                values.delete(key);
            },
            close: async () => {},
        };
        const { libraries } = await createReport({
            ...options,
            libraries: [fake(async () => memory)],
            stallMs: 1000,
        });

        expect(libraries[0]!.results.commands)
            .to.have.property('error')
            .that.matches(/^No connection is named /v);
    });
});

suite('assertReachable', () => {
    test('resolves when Valkey answers', async () => {
        await assertReachable(valkeyUrl);
    });

    test('rejects when Valkey is down, so no report runs', async () => {
        const url = await unreachableUrl();
        await expect(assertReachable(url)).to.eventually.be.rejectedWith(
            `Valkey isn't reachable at ${url}`
        );
    });
});

suite('cellsOf', () => {
    const results: Results = {
        stampede: { loads: 1, reads: 20, returned: 20 },
        invalidation: { inFlightRead: 'old', nextRead: 'new' },
        crash: { loadDelayMs: 503, cached: true },
        unavailable: {
            read: { outcome: 'resolved', value: 'loaded' },
            loads: 1,
            invalidate: { outcome: 'rejected', error: 'down' },
        },
        commands: { miss: 7, hit: 3 },
    };

    test("describes lease-cache's results", () => {
        expect(cellsOf(results).map(({ text }) => text)).to.deep.equal([
            '1 load',
            'The new row',
            'Loads 503 ms after the crashed read began, and caches',
            'Loads, and returns the value',
            'Rejects (down)',
            '7',
            '3',
        ]);
    });

    test('describes other results', () => {
        expect(
            cellsOf({
                ...results,
                stampede: { loads: 5, reads: 20, returned: 18 },
                invalidation: { inFlightRead: 'old', nextRead: 'old' },
                crash: { loadDelayMs: 2, cached: false },
                unavailable: {
                    read: { outcome: 'resolved', value: 'loaded' },
                    loads: 0,
                    invalidate: { outcome: 'resolved', value: undefined },
                },
            })
                .slice(0, 5)
                .map(({ text }) => text)
        ).to.deep.equal([
            "5 loads (2 of 20 reads didn't return the value)",
            'The old row, cached until it expires',
            'Loads 2 ms after the crashed read began, without caching',
            'Returns a value without loading',
            'Resolves, though nothing was deleted',
        ]);
        expect(
            cellsOf({
                ...results,
                unavailable: {
                    read: { outcome: 'rejected', error: 'down' },
                    loads: 0,
                    invalidate: { outcome: 'stalled', afterMs: 5000 },
                },
            })
                .slice(3, 5)
                .map(({ text }) => text)
        ).to.deep.equal(['Rejects (down)', 'Still pending after 5 s']);
    });
});
