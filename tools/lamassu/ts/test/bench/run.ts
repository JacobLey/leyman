/* eslint-disable no-console -- A script: printing is its output */
// Times the gate's calls that take many rows at once, and the heap a live gate keeps per row, on the policy, rows and
// loaders of the Go benchmark (tools/lamassu/go/bench_test.go), so the two languages' numbers compare. Each timed op
// makes a new gate, as a request does, and checks its result.
//
// It leaves out everything around the gate: loaders answer from memory with plain functions (no database, no
// network), the audit sink does nothing, and pages use plain cursors, so nothing is sealed. The numbers are the gate's
// own cost, not a request's. Never in CI:
//
//     nx run lamassu:bench -- [scale]
//
// prints one JSON object per case and size to stdout, progress to stderr. Times are per op, in milliseconds: the
// median, min and max of the samples, and microseconds per row (per row handed in; for `page`, per row of the page).
// `scale` (default 1) multiplies the time spent warming up and timing each case.
import type { Gate } from '#internal/lib/policy.js';
import type { BenchTypes, Doc } from '#test/bench/world.js';
import { performance } from 'node:perf_hooks';
import { benchDocs, benchFetcher, benchGate, benchSources } from '#test/bench/world.js';

const scaleArg = process.argv.at(2) ?? '1';
const scale = Number(scaleArg);
if (!Number.isFinite(scale) || scale <= 0) {
    throw new TypeError(`The scale must be a positive number, not ${scaleArg}`);
}
const collect = globalThis.gc;
if (collect === undefined) {
    throw new TypeError('Run node with --expose-gc, as `nx run lamassu:bench` does');
}

// Warm-up before timing lets the JIT settle; the timed part then takes about a second per case
const warmupMs = 300 * scale;
const timedMs = 1200 * scale;
// A sample takes at least this long, so a timer's resolution doesn't swamp a fast op: faster ops run several to a sample
const minSampleMs = 1;
const minSamples = 10;
const maxSamples = 1000;

const round = (value: number): number => Number(value.toPrecision(4));

const sortedMedian = (sorted: readonly number[]): number => {
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/**
 * Throws unless a result is what the case should return, so a bench that measures an error path fails loudly.
 *
 * @param isExpected - whether it is
 * @param message - what was expected
 * @throws {Error} when it isn't
 */
const check = (isExpected: boolean, message: string): void => {
    if (!isExpected) {
        throw new Error(`Unexpected result: ${message}`);
    }
};

/**
 * Warms an op up, then times it in samples of one or more runs, and prints the time per run.
 *
 * @param name - the case
 * @param size - the rows the op takes, or `null` for none
 * @param op - one run, which checks its own result
 */
const time = async (name: string, size: number | null, op: () => Promise<void>): Promise<void> => {
    collect();
    let warmed = 0;
    const warmStart = performance.now();
    while (warmed < 3 || performance.now() - warmStart < warmupMs) {
        await op();
        warmed++;
    }
    const perRun = (performance.now() - warmStart) / warmed;
    const batch = Math.max(1, Math.ceil(minSampleMs / perRun));
    const samples = Math.min(
        maxSamples,
        Math.max(minSamples, Math.round(timedMs / (perRun * batch)))
    );

    collect();
    const times: number[] = [];
    for (let sample = 0; sample < samples; sample++) {
        const start = performance.now();
        for (let run = 0; run < batch; run++) {
            await op();
        }
        times.push((performance.now() - start) / batch);
    }
    times.sort((a, b) => a - b);
    const medianMs = sortedMedian(times);
    console.log(
        JSON.stringify({
            case: name,
            size,
            runs: samples * batch,
            samples,
            medianMs: round(medianMs),
            minMs: round(times[0]!),
            maxMs: round(times.at(-1)!),
            ...(size !== null && { usPerRow: round((medianMs * 1000) / size) }),
        })
    );
};

// Holds the gate across a heap reading
const held: unknown[] = [];

/**
 * Reads the heap a live gate keeps per row after one call, a few times, and prints the median. The inputs are built
 * before the first reading and the result dropped before the second, so only what the gate holds counts.
 *
 * @param name - the case
 * @param rows - the rows the call takes
 * @param call - makes a gate, calls it and returns the gate
 */
const retained = async (
    name: string,
    rows: number,
    call: () => Promise<unknown>
): Promise<void> => {
    const readingCount = 5;
    const perRow: number[] = [];
    // Calls in a frame of its own, which ends before the reading: a value awaited in this loop's frame could stay
    // referenced from it into the next reading
    const hold = async (): Promise<void> => {
        held.push(await call());
    };
    // Lets pending jobs finish and collects, until the heap stops shrinking: garbage of the cases before (a gate's
    // memo of 500,000 rows) can take more than one collection to free, and freed between the readings it would
    // cancel out the gate's growth
    const heapUsed = async (): Promise<number> => {
        let last = Number.POSITIVE_INFINITY;
        for (let attempt = 0; attempt < 20; attempt++) {
            await new Promise(resolve => {
                setImmediate(resolve);
            });
            collect();
            const used = process.memoryUsage().heapUsed;
            if (last - used < 64 * 1024) {
                return used;
            }
            last = used;
        }
        return last;
    };
    // The first call is a warm-up, whatever it compiles left out of the readings
    for (let reading = 0; reading <= readingCount; reading++) {
        const before = await heapUsed();
        await hold();
        const after = await heapUsed();
        check(held.pop() !== undefined, 'the gate held');
        if (reading > 0) {
            perRow.push((after - before) / rows);
        }
    }
    perRow.sort((a, b) => a - b);
    console.log(
        JSON.stringify({
            case: name,
            size: rows,
            readings: readingCount,
            bytesPerRow: round(sortedMedian(perRow)),
            minBytesPerRow: round(perRow[0]!),
            maxBytesPerRow: round(perRow.at(-1)!),
        })
    );
};

/**
 * Keys of every tenth document of `size * 10`, all ada's, with the sources over them, as the Go benchmark writes.
 *
 * @param size - how many keys
 * @returns the keys and the sources
 */
const retitleInputs = (
    size: number
): { keys: { id: string }[]; sources: ReturnType<typeof benchSources> } => {
    const docs = benchDocs(size * 10, false);
    return {
        keys: docs.filter((_, index) => index % 10 === 0).map(({ id }) => ({ id })),
        sources: benchSources(docs),
    };
};

/**
 * Retitles documents by key, all or nothing, and checks the write is approved.
 *
 * @param gate - a new gate
 * @param keys - ada's documents
 */
const retitle = async (gate: Gate<BenchTypes>, keys: readonly { id: string }[]): Promise<void> => {
    const decided = await gate.authorizeMany('doc', {
        op: 'retitle',
        patch: { title: 'new' },
        views: ['card'],
        mode: 'all-or-nothing',
        keys,
    });
    check(decided.outcome === 'approved', 'approved');
};

const card = { views: ['card'] } as const;
// Every even document is visible: ada's own, and those in an even folder of her team
const visibleOf = (size: number): number => Math.ceil(size / 2);
const progress = (name: string): void => {
    console.error(`${name}...`);
};

progress('createGate');
{
    const sources = benchSources(benchDocs(1000, false));
    await time('createGate', null, async () => {
        check(typeof benchGate(sources).filter === 'function', 'a gate');
    });
}

for (const size of [25, 100, 1000, 10_000, 50_000]) {
    progress(`filter ${size}`);
    const docs = benchDocs(size, false);
    const sources = benchSources(docs);
    await time('filter', size, async () => {
        const { visible } = await benchGate(sources).filter('doc', docs, card);
        check(visible.length === visibleOf(size), `${visibleOf(size)} visible rows`);
    });
}

{
    // Every tenth document is visible (ada's own), so a page walks about ten times its size in candidates. The
    // fetcher is asked for `limit` candidates at a time (batchSize's default), with fetches enough to fill the page.
    const docs = benchDocs(10_000, true);
    const sources = benchSources(docs);
    const fetch = benchFetcher(docs);
    for (const size of [25, 100]) {
        progress(`page ${size}`);
        await time('page', size, async () => {
            const { visible, nextCursor } = await benchGate(sources).page('doc', {
                ...card,
                cursor: 'unsafePlain',
                limit: size,
                maxFetches: 100,
                fetch,
            });
            check(
                visible.length === size && visible.at(-1)?.id === docs[(size - 1) * 10]!.id,
                `the first ${size} of ada's documents`
            );
            check(nextCursor !== null, 'a next page');
        });
    }
}

for (const size of [1000, 10_000, 50_000]) {
    progress(`countVisible ${size}`);
    const docs: readonly Doc[] = benchDocs(size, true);
    const sources = benchSources(docs);
    const fetch = benchFetcher(docs);
    await time('countVisible', size, async () => {
        const { count, nextCursor } = await benchGate(sources).countVisible('doc', {
            ...card,
            cursor: 'unsafePlain',
            batchSize: 500,
            maxFetches: size,
            fetch,
        });
        check(count === size / 10 && nextCursor === null, `${size / 10} counted to the end`);
    });
}

for (const size of [1000, 10_000, 50_000]) {
    progress(`authorizeMany ${size}`);
    const { keys, sources } = retitleInputs(size);
    await time('authorizeMany', size, async () => {
        await retitle(benchGate(sources), keys);
    });
}

for (const size of [10_000, 100_000]) {
    progress(`retained filter ${size}`);
    const docs = benchDocs(size, false);
    const sources = benchSources(docs);
    await retained('retained:filter', size, async () => {
        const gate = benchGate(sources);
        const { visible } = await gate.filter('doc', docs, card);
        check(visible.length === visibleOf(size), `${visibleOf(size)} visible rows`);
        return gate;
    });
}

{
    const size = 10_000;
    progress(`retained authorizeMany ${size}`);
    const { keys, sources } = retitleInputs(size);
    await retained('retained:authorizeMany', size, async () => {
        const gate = benchGate(sources);
        await retitle(gate, keys);
        return gate;
    });
}
