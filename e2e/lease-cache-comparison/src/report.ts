import type { Library } from './libraries.js';
import type {
    CommandsResult,
    CrashResult,
    InvalidationResult,
    Outcome,
    ScenarioContext,
    StampedeResult,
    UnavailableResult,
} from './scenarios.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { alternativeLibraries, leaseCacheLibrary, leaseCacheTiming, ttlMs } from './libraries.js';
import {
    commands,
    crash,
    invalidation,
    messageOf,
    stampede,
    stampedeLeaseMs,
    stampedeSize,
    unavailable,
} from './scenarios.js';
import { assertReachable, valkeyUrl } from './valkey.js';

/**
 * A scenario that threw, such as a library rejecting or stalling where the scenario needs a value. A result like any
 * other.
 */
export interface Failed {
    readonly error: string;
}

/**
 * What one library did in every scenario.
 */
export interface Results {
    readonly stampede: Failed | StampedeResult;
    readonly invalidation: Failed | InvalidationResult;
    readonly crash: CrashResult | Failed;
    readonly unavailable: Failed | UnavailableResult;
    readonly commands: CommandsResult | Failed;
}

/**
 * A row of the report's table.
 */
export interface Row {
    readonly id: string;
    readonly title: string;
    readonly description: string;
}

/**
 * One library's result in a row, as the table shows it.
 */
export interface Cell {
    readonly text: string;
}

/**
 * One library's results.
 */
export interface LibraryReport {
    readonly name: string;
    readonly packageName: string;
    readonly version: string;
    /**
     * The other packages its setup needs, and their versions.
     */
    readonly with: readonly { readonly packageName: string; readonly version: string }[];
    /**
     * The option it is set up with for Valkey being down, or `null` where it has none.
     */
    readonly unavailableOption: string | null;
    readonly results: Results;
    /**
     * Its results in the order of the report's `rows`.
     */
    readonly cells: readonly Cell[];
}

/**
 * The report the docs site shows.
 */
export interface Report {
    readonly generatedAt: string;
    readonly commit: string;
    readonly settings: {
        readonly instances: number;
        readonly readsPerInstance: number;
        readonly ttlMs: number;
        readonly leaseMs: number;
        /**
         * The `leaseMs` of lease-cache in the stampede, longer than its load is held back.
         */
        readonly stampedeLeaseMs: number;
        readonly pollMs: number;
        readonly waitMs: number;
        readonly stallMs: number;
    };
    readonly rows: readonly Row[];
    readonly libraries: readonly LibraryReport[];
}

/**
 * What a report needs that isn't one of its results.
 */
export interface ReportOptions {
    /**
     * Commit the libraries ran at.
     */
    readonly commit: string;
    /**
     * When it ran, as an ISO 8601 string.
     */
    readonly generatedAt: string;
    /**
     * Libraries to run, defaulting to lease-cache and its alternatives.
     */
    readonly libraries?: readonly Library[];
    /**
     * How long to wait on a library before calling it stalled, in milliseconds.
     */
    readonly stallMs?: number;
}

/**
 * Long enough that lease-cache's slowest scenario, the crash (`leaseMs`, then a load), fits many times over on a slow
 * runner.
 */
const defaultStallMs = 5000;

const millisecondsPerSecond = 1000;

/**
 * How a promise that didn't resolve reads in a cell.
 *
 * @param outcome - how it settled
 * @returns how it reads in a cell
 */
const outcomeCell = (outcome: Exclude<Outcome<unknown>, { outcome: 'resolved' }>): string =>
    outcome.outcome === 'rejected'
        ? `Rejects (${outcome.error})`
        : `Still pending after ${outcome.afterMs / millisecondsPerSecond} s`;

/**
 * The table's rows, each with how a library's results read in it.
 */
const rows: readonly (Row & {
    readonly scenario: keyof Results;
    readonly cell: (result: never) => string;
})[] = [
    {
        id: 'stampede',
        title: 'Loads when every instance misses at once',
        description: `${stampedeSize.instances} instances each read the same missing key ${stampedeSize.readsPerInstance} times at once. Times the loader ran.`,
        scenario: 'stampede',
        cell: ({ loads, reads, returned }: StampedeResult) => {
            const text = `${loads} ${loads === 1 ? 'load' : 'loads'}`;
            const failed = reads - returned;
            return failed === 0
                ? text
                : `${text} (${failed} of ${reads} reads didn't return the value)`;
        },
    },
    {
        id: 'invalidation',
        title: 'Read after an invalidation that lands mid-load',
        description:
            'One instance reads the row and is still loading when another changes the row and invalidates the key. What the next read returns.',
        scenario: 'invalidation',
        cell: ({ nextRead }: InvalidationResult) =>
            nextRead === 'new' ? 'The new row' : 'The old row, cached until it expires',
    },
    {
        id: 'crash',
        title: 'Next read after the loading instance crashes',
        description: `The instance loading a key crashes before its load returns, and a read on another instance follows. When that read's load started, from the start of the crashed read, whose lease-cache lease runs out after ${leaseCacheTiming.leaseMs} ms. And whether it cached what it loaded.`,
        scenario: 'crash',
        cell: ({ loadDelayMs, cached }: CrashResult) =>
            `Loads ${loadDelayMs} ms after the crashed read began${cached ? ', and caches' : ', without caching'}`,
    },
    {
        id: 'unavailable-read',
        title: 'Read while Valkey is down',
        description: 'Valkey refuses every connection. What a read does.',
        scenario: 'unavailable',
        cell: ({ read, loads }: UnavailableResult) => {
            if (read.outcome !== 'resolved') {
                return outcomeCell(read);
            }
            return loads > 0 ? 'Loads, and returns the value' : 'Returns a value without loading';
        },
    },
    {
        id: 'unavailable-invalidate',
        title: 'Invalidate while Valkey is down',
        description:
            'Valkey refuses every connection. What an invalidation does, which is how the writer finds out the old value may still be cached.',
        scenario: 'unavailable',
        cell: ({ invalidate }: UnavailableResult) =>
            invalidate.outcome === 'resolved'
                ? 'Resolves, though nothing was deleted'
                : outcomeCell(invalidate),
    },
    {
        id: 'commands-miss',
        title: 'Valkey commands for a miss',
        description:
            'Commands Valkey runs for one read of a missing key that no one else reads, counting a script and each command it runs.',
        scenario: 'commands',
        cell: ({ miss }: CommandsResult) => String(miss),
    },
    {
        id: 'commands-hit',
        title: 'Valkey commands for a hit',
        description:
            'Commands Valkey runs for one read of a cached key, counting a script and each command it runs.',
        scenario: 'commands',
        cell: ({ hit }: CommandsResult) => String(hit),
    },
];

/**
 * How a library's results read in the table.
 *
 * @param results - what it did
 * @returns its cells, in the order of the report's rows
 */
export const cellsOf = (results: Results): Cell[] =>
    rows.map(({ scenario, cell }) => {
        const result = results[scenario];
        return { text: 'error' in result ? `Failed: ${result.error}` : cell(result as never) };
    });

/**
 * Run a scenario, keeping a failure as its result.
 *
 * @param run - the scenario
 * @returns its result, or why it failed
 */
const attempt = async <T>(run: () => Promise<T>): Promise<Failed | T> => {
    try {
        return await run();
    } catch (error) {
        return { error: messageOf(error) };
    }
};

/**
 * Run every scenario on one library.
 *
 * @param library - what to run
 * @param context - where it runs
 * @returns what it did
 */
const runLibrary = async (library: Library, context: ScenarioContext): Promise<Results> => ({
    stampede: await attempt(async () => stampede(library, context)),
    invalidation: await attempt(async () => invalidation(library, context)),
    crash: await attempt(async () => crash(library, context)),
    unavailable: await attempt(async () => unavailable(library, context)),
    commands: await attempt(async () => commands(library, context)),
});

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

const versionOf = async (packageName: string): Promise<string> => {
    const packageJson = await readFile(
        Path.join(packageRoot, 'node_modules', packageName, 'package.json'),
        'utf8'
    );
    return (JSON.parse(packageJson) as { version: string }).version;
};

/**
 * Run every library through the scenarios. A library failing or stalling is a result: only a problem with the
 * comparison itself throws, such as Valkey not being reachable.
 *
 * @param options - what it needs beyond the results
 * @returns report to publish
 */
export const createReport = async ({
    commit,
    generatedAt,
    libraries = [leaseCacheLibrary, ...alternativeLibraries],
    stallMs = defaultStallMs,
}: ReportOptions): Promise<Report> => {
    // Without Valkey, every cell would be a failure, which is a broken run rather than a result
    await assertReachable(valkeyUrl);
    const run = randomUUID();
    const reports: LibraryReport[] = [];
    // One at a time, so no library's load on Valkey slows another's
    for (const library of libraries) {
        const results = await runLibrary(library, {
            url: valkeyUrl,
            prefix: `lease-cache-comparison:${run}:${library.name}`,
            stallMs,
        });
        reports.push({
            name: library.name,
            packageName: library.packageName,
            version: await versionOf(library.packageName),
            with: await Promise.all(
                library.with.map(async packageName => ({
                    packageName,
                    version: await versionOf(packageName),
                }))
            ),
            unavailableOption: library.unavailableOption,
            cells: cellsOf(results),
            results,
        });
    }
    return {
        generatedAt,
        commit,
        settings: {
            ...stampedeSize,
            ttlMs,
            ...leaseCacheTiming,
            stampedeLeaseMs: stampedeLeaseMs(stallMs),
            stallMs,
        },
        rows: rows.map(({ id, title, description }) => ({ id, title, description })),
        libraries: reports,
    };
};

/**
 * Run the report, and write it to a file.
 *
 * @param path - where to write it
 * @param options - what it needs beyond the results
 */
export const writeReport = async (path: string, options: ReportOptions): Promise<void> => {
    const report = await createReport(options);
    await mkdir(Path.dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
};

/**
 * What a report run from the command line says about itself.
 *
 * @returns the time now, and the commit CI gave in `COMPARISON_COMMIT`, since Dagger's source has no `.git`
 */
export const environmentOptions = (): ReportOptions => ({
    // eslint-disable-next-line n/no-process-env -- The only way CI can say which commit it is
    commit: process.env.COMPARISON_COMMIT ?? 'local',
    generatedAt: Temporal.Now.instant().toString({ smallestUnit: 'millisecond' }),
});
