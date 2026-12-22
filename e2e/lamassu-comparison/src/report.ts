import type { CaseContext, CaseId, Json, Library, Service, Services } from '#internal/cases.js';
import type { Dataset } from '#internal/seed.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { caseIds, costPageSize, listingPageSize, messageOf, searchLimit } from '#internal/cases.js';
import { caslLibrary } from '#internal/libraries/casl.js';
import { cedarLibrary } from '#internal/libraries/cedar.js';
import { cerbosLibrary } from '#internal/libraries/cerbos.js';
import { lamassuLibrary } from '#internal/libraries/lamassu.js';
import { openfgaLibrary } from '#internal/libraries/openfga.js';
import { rlsLibrary } from '#internal/libraries/rls.js';
import { zenstackLibrary } from '#internal/libraries/zenstack.js';
import { adaVisible, createBenchDataset, createSmallDataset } from '#internal/seed.js';

/**
 * Lamassu, then the libraries it is compared to.
 */
export const libraries: readonly Library[] = [
    lamassuLibrary,
    caslLibrary,
    zenstackLibrary,
    rlsLibrary,
    cedarLibrary,
    cerbosLibrary,
    openfgaLibrary,
];

/**
 * A row of the report's table.
 */
export interface Row {
    readonly id: CaseId;
    readonly title: string;
    readonly description: string;
    /**
     * What lamassu's test asserts of its cell, or `null` for a row reported and never tested.
     */
    readonly tested: string | null;
}

const fullName = new Intl.NumberFormat('en-US');

/**
 * The rows, in the order of {@link caseIds}.
 *
 * @param scaled - how many documents the search and cost cases run on
 * @returns each row
 */
const rowsOf = (scaled: number): readonly Row[] => [
    {
        id: 'raw-join',
        title: 'A raw join hands over a hidden row’s columns',
        description:
            'A raw SQL join returns a document ada sees (its key and every column) with the title of one she can’t see. What reaches the caller.',
        tested: 'The row comes back as stored, without the hidden title.',
    },
    {
        id: 'deny-fact',
        title: 'A deny rule’s fact isn’t loaded',
        description:
            'Ada is a member of the document’s workspace, and it is under a legal hold that can’t be loaded. For lamassu: the hold’s loader throws, leaves the key unanswered, or isn’t given. For the others: the app copies no hold onto what it hands over (CASL, Cedar, Cerbos), wrote no hold tuple (OpenFGA), or can’t read the holds table (RLS, ZenStack).',
        tested: 'Each of the three is refused, with the error named.',
    },
    {
        id: 'beyond-one-answer',
        title: 'More visible rows than one answer',
        description: `Ada sees ${fullName.format(adaVisible)} documents. How the library lists them all.`,
        tested: `Every one of the ${fullName.format(adaVisible)} comes back once, newest first, in pages of at most ${listingPageSize}.`,
    },
    {
        id: 'search',
        title: 'Full-text search under the policy',
        description: `Three personas each search ${fullName.format(scaled)} documents for words, newest ${searchLimit} matches first. Median times, which no test bounds.`,
        tested: 'Each page holds the newest matches the gate allows: the same as the gate filtering every match.',
    },
    {
        id: 'write-hides',
        title: 'A write that would hide the row from its writer',
        description:
            'Dee sees a document through a share of its folder, and files it in the folder above, which isn’t shared with her.',
        tested: 'Forbidden by the op’s `keepsVisible` before anything is written; the document stays in its folder.',
    },
    {
        id: 'queries-per-page',
        title: 'Queries per page',
        description: `Queries sent to Postgres for one page of ${costPageSize} documents, newest first, on ${fullName.format(scaled)} documents. Where lamassu loses: it loads each row fact in a query of its own.`,
        tested: null,
    },
    {
        id: 'decide-50',
        title: 'Time to decide 50 rows',
        description:
            'One request deciding 50 rows with every fact at hand, by a small policy (author or member, unless held or suspended). Median time: in the process for lamassu, CASL and Cedar, and one call to a server in Docker on the same host for Cerbos and OpenFGA. Where lamassu loses to CASL.',
        tested: null,
    },
];

/**
 * A library's cell in a row.
 */
export interface Cell {
    readonly text: string;
    /**
     * Whether the cell is a result of this run, rather than a note on why the library has nothing to run.
     */
    readonly ran: boolean;
}

/**
 * One library's results.
 */
export interface LibraryReport {
    readonly name: string;
    /**
     * Its npm package, or `null` for Postgres's row-level security.
     */
    readonly packageName: string | null;
    /**
     * Its version, or Postgres's for row-level security.
     */
    readonly version: string;
    readonly with: readonly { readonly packageName: string; readonly version: string }[];
    readonly setup: string;
    /**
     * The image of the server it ran against, if it needs one.
     */
    readonly server: string | null;
    /**
     * Whether it ran: `false` when its server wasn't given.
     */
    readonly ran: boolean;
    /**
     * Its cells, in the order of the report's rows.
     */
    readonly cells: readonly Cell[];
    /**
     * The result each cell was read from, by case, or the error of one that failed.
     */
    readonly results: Readonly<Partial<Record<CaseId, Json>>>;
}

/**
 * The report the docs site shows.
 */
export interface Report {
    readonly generatedAt: string;
    readonly commit: string;
    readonly settings: {
        /**
         * Documents of the dataset the behaviour cases run on.
         */
        readonly smallDocuments: number;
        /**
         * Documents of the dataset the search and cost cases run on.
         */
        readonly scaledDocuments: number;
        readonly searchPersonas: readonly number[];
        readonly searchWords: number;
        readonly searchLimit: number;
    };
    readonly rows: readonly Row[];
    readonly libraries: readonly LibraryReport[];
}

/**
 * What a report needs that isn't one of its results.
 */
export interface ReportOptions {
    readonly commit: string;
    /**
     * When it ran, as an ISO 8601 string.
     */
    readonly generatedAt: string;
    readonly services: Services;
    /**
     * The search and cost cases' dataset: the demo's bench dataset of 250,000 documents, or the small one, for tests.
     */
    readonly scale: 'bench' | 'small';
    /**
     * Libraries to run, defaulting to {@link libraries}.
     */
    readonly libraries?: readonly Library[];
}

/**
 * How each scale's dataset for the search and cost cases is made.
 */
const scaledDatasets = {
    bench: createBenchDataset,
    small: createSmallDataset,
} as const satisfies Record<ReportOptions['scale'], () => Promise<Dataset>>;

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

const versionOf = async (packageName: string): Promise<string> => {
    const packageJson = await readFile(
        Path.join(packageRoot, 'node_modules', packageName, 'package.json'),
        'utf8'
    );
    return (JSON.parse(packageJson) as { version: string }).version;
};

const serviceNames = { openfga: 'OpenFGA', cerbos: 'Cerbos' } as const;

/**
 * Checks a service answers, before a report runs, so a report is never all failures.
 *
 * @param name - the service
 * @param url - its HTTP API
 * @rejects {Error} When it doesn't answer
 */
const assertReachable = async (name: string, url: string): Promise<void> => {
    try {
        const response = await fetch(
            new URL(name === 'cerbos' ? '/_cerbos/health' : '/healthz', url)
        );
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
    } catch (error) {
        throw new Error(`${name} isn't reachable at ${url}`, { cause: error });
    }
};

/**
 * Runs one library's cases. A case that throws is a result like any other.
 *
 * @param library - what to run
 * @param context - what it runs on
 * @returns its cells and results
 */
const runLibrary = async (
    library: Library,
    context: CaseContext
): Promise<Pick<LibraryReport, 'cells' | 'ran' | 'results'>> => {
    if (library.service !== null && context.services[library.service] === null) {
        const text = `Not run: needs ${serviceNames[library.service]}, which only the report's Dagger run starts`;
        return { ran: false, cells: caseIds.map(() => ({ text, ran: false })), results: {} };
    }
    let run;
    try {
        run = await library.start(context);
    } catch (error) {
        const message = messageOf(error);
        return {
            ran: true,
            cells: caseIds.map(() => ({ text: `Failed: ${message}`, ran: true })),
            results: Object.fromEntries(caseIds.map(id => [id, { error: message }])),
        };
    }
    const cells: Cell[] = [];
    const results: Partial<Record<CaseId, Json>> = {};
    try {
        for (const id of caseIds) {
            const runCase = run.cases[id];
            if (typeof runCase === 'string') {
                cells.push({ text: runCase, ran: false });
                continue;
            }
            try {
                const { text, result } = await runCase();
                cells.push({ text, ran: true });
                results[id] = result;
            } catch (error) {
                const message = messageOf(error);
                cells.push({ text: `Failed: ${message}`, ran: true });
                results[id] = { error: message };
            }
        }
    } finally {
        await run.close();
    }
    return { ran: true, cells, results };
};

/**
 * Runs every library through the cases, each on its own, one after another, so none slows another's times. A library
 * failing is a result: only a problem with the comparison itself throws, such as Postgres or a service that was given
 * not answering.
 *
 * @param options - what it needs beyond the results
 * @returns report to publish
 */
export const createReport = async ({
    commit,
    generatedAt,
    services,
    scale,
    libraries: compared = libraries,
}: ReportOptions): Promise<Report> => {
    for (const [name, service] of Object.entries(services) as [keyof Services, Service | null][]) {
        if (service !== null) {
            await assertReachable(name, service.url);
        }
    }
    const small = await createSmallDataset();
    try {
        const scaled = await scaledDatasets[scale]();
        try {
            const context: CaseContext = { small, scaled, services };
            const { rows } = await small.database.pool.query<{ version: string }>(
                "SELECT current_setting('server_version') AS version"
            );
            const postgres = rows[0]!.version;
            const reports: LibraryReport[] = [];
            for (const library of compared) {
                reports.push({
                    name: library.name,
                    packageName: library.packageName,
                    version:
                        library.packageName === null
                            ? postgres
                            : await versionOf(library.packageName),
                    with: await Promise.all(
                        library.with.map(async packageName => ({
                            packageName,
                            version: await versionOf(packageName),
                        }))
                    ),
                    setup: library.setup,
                    server:
                        library.service === null
                            ? null
                            : (services[library.service]?.image ?? null),
                    ...(await runLibrary(library, context)),
                });
            }
            return {
                generatedAt,
                commit,
                settings: {
                    smallDocuments: small.documents,
                    scaledDocuments: scaled.documents,
                    searchPersonas: scaled.personas,
                    searchWords: scaled.words.length,
                    searchLimit,
                },
                rows: rowsOf(scaled.documents),
                libraries: reports,
            };
        } finally {
            await scaled.database.drop();
        }
    } finally {
        await small.database.drop();
    }
};

/**
 * Runs the report, and writes it to a file.
 *
 * @param path - where to write it
 * @param options - what it needs beyond the results
 */
export const writeReport = async (path: string, options: ReportOptions): Promise<void> => {
    const report = await createReport(options);
    await mkdir(Path.dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
};

/* eslint-disable n/no-process-env -- How CI says which commit it is, and where its services are */

/**
 * A service from the environment: its URL in `<NAME>_URL` and its image in `<NAME>_IMAGE`, as the report's Dagger run
 * sets them.
 *
 * @param name - the service's prefix
 * @returns the service, or `null` when its URL isn't set
 */
const serviceFromEnvironment = (name: string): Services['openfga'] => {
    const url = process.env[`${name}_URL`];
    return url === undefined ? null : { url, image: process.env[`${name}_IMAGE`] ?? 'unknown' };
};

/**
 * The dataset the search and cost cases run on, from `COMPARISON_SCALE`.
 *
 * @returns `bench` when it isn't set, as the published report runs
 * @throws {Error} when it is set to anything but `bench` or `small`
 */
const scaleFromEnvironment = (): ReportOptions['scale'] => {
    const scale = process.env.COMPARISON_SCALE ?? 'bench';
    if (scale === 'bench' || scale === 'small') {
        return scale;
    }
    throw new Error(`COMPARISON_SCALE must be "bench" or "small", not ${JSON.stringify(scale)}`);
};

/**
 * What a report run from the command line says about itself.
 *
 * @returns the time now, the commit CI gave in `COMPARISON_COMMIT` (Dagger's source has no `.git`), the services from
 * `OPENFGA_URL` and `CERBOS_URL` (with `OPENFGA_IMAGE` and `CERBOS_IMAGE`), and the dataset `COMPARISON_SCALE` names,
 * the bench dataset when it names none
 */
export const environmentOptions = (): ReportOptions => ({
    commit: process.env.COMPARISON_COMMIT ?? 'local',
    generatedAt: Temporal.Now.instant().toString({ smallestUnit: 'millisecond' }),
    services: {
        openfga: serviceFromEnvironment('OPENFGA'),
        cerbos: serviceFromEnvironment('CERBOS'),
    },
    scale: scaleFromEnvironment(),
});

/* eslint-enable n/no-process-env */
