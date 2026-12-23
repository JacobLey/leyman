import type { CacheInstance, InstanceOptions, Library } from './libraries.js';
import { performance } from 'node:perf_hooks';
import { commandCounter, unreachableUrl } from './valkey.js';

/**
 * Where a scenario runs.
 */
export interface ScenarioContext {
    /**
     * Valkey every instance shares.
     */
    readonly url: string;
    /**
     * Prefix of the library's keys in this run.
     */
    readonly prefix: string;
    /**
     * How long to wait on a library before calling it stalled, in milliseconds.
     */
    readonly stallMs: number;
}

/**
 * How a promise from a library settled, within the time allowed.
 *
 * @template T - its value
 */
export type Outcome<T> =
    | { readonly outcome: 'rejected'; readonly error: string }
    | { readonly outcome: 'resolved'; readonly value: T }
    | {
          readonly outcome: 'stalled';
          /**
           * How long it was waited on, still pending.
           */
          readonly afterMs: number;
      };

/**
 * Instances in the stampede, and reads each makes at once.
 */
const stampedeInstances = 5;
const stampedeReads = 4;
export const stampedeSize = {
    instances: stampedeInstances,
    readsPerInstance: stampedeReads,
} as const;

/**
 * The lease of lease-cache in the stampede: longer than the load is held back (at most `stallMs`), so it can't run out
 * and let a second load start, however slowly the instances start.
 *
 * @param stallMs - how long the stampede may hold its load back
 * @returns its `leaseMs`
 */
export const stampedeLeaseMs = (stallMs: number): number => stallMs * 2;

const ignore = (): void => {};

/**
 * Message of anything thrown, for the report.
 *
 * @param error - anything thrown
 * @returns its message
 */
export const messageOf = (error: unknown): string =>
    Error.isError(error) ? error.message : String(error);

/**
 * Wait for a promise, but no longer than `ms`.
 *
 * @param promise - from the library
 * @param ms - how long to wait
 * @returns how it settled
 */
const settle = async <T>(promise: Promise<T>, ms: number): Promise<Outcome<T>> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<Outcome<T>>(resolve => {
        timer = setTimeout(() => {
            resolve({ outcome: 'stalled', afterMs: ms });
        }, ms);
    });
    try {
        const settled = (async (): Promise<Outcome<T>> => {
            try {
                return { outcome: 'resolved', value: await promise };
            } catch (error) {
                return { outcome: 'rejected', error: messageOf(error) };
            }
        })();
        return await Promise.race([settled, stalled]);
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Wait for a promise a scenario needs, but no longer than `ms`.
 *
 * @param promise - from the library
 * @param ms - how long to wait
 * @returns its value
 * @rejects {Error} When it rejects or stalls, which fails the scenario for that library
 */
const within = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
    const settled = await settle(promise, ms);
    if (settled.outcome === 'resolved') {
        return settled.value;
    }
    throw new Error(
        settled.outcome === 'rejected' ? settled.error : `Stalled for more than ${ms} ms`
    );
};

/**
 * Set up instances of a library, run a scenario on them, then close them, each once.
 *
 * @param library - what to run
 * @param context - where it runs
 * @param options - each instance's options beyond the context's, by its index
 * @param run - the scenario
 * @returns what the scenario returns
 */
const withInstances = async <T>(
    library: Library,
    context: ScenarioContext,
    options: readonly Partial<InstanceOptions>[],
    run: (instances: readonly CacheInstance[]) => Promise<T>
): Promise<T> => {
    const closed = new Set<number>();
    const instances: CacheInstance[] = [];
    try {
        for (const [index, instanceOptions] of options.entries()) {
            const instance = await within(
                library.connect({
                    url: context.url,
                    prefix: context.prefix,
                    name: `${context.prefix}:${index}`,
                    ...instanceOptions,
                }),
                context.stallMs
            );
            instances.push({
                ...instance,
                close: async () => {
                    if (closed.has(index)) {
                        return;
                    }
                    closed.add(index);
                    await instance.close();
                },
            });
        }
        return await run(instances);
    } finally {
        await Promise.all(instances.map(async ({ close }) => close()));
    }
};

/**
 * Database loads for one key, when every instance misses it at once.
 */
export interface StampedeResult {
    /**
     * Times the loader ran.
     */
    readonly loads: number;
    /**
     * Reads made, across every instance.
     */
    readonly reads: number;
    /**
     * Reads that returned the loaded value.
     */
    readonly returned: number;
}

/**
 * Every instance reads the same missing key, several times at once. The load is held back until each instance has
 * either started a load or is waiting on one, so no read can find the value cached yet, whatever the timing. A
 * library that does neither within the time allowed is let go anyway.
 *
 * @param library - what to run
 * @param context - where it runs
 * @returns how many loads there were
 */
export const stampede = async (
    library: Library,
    context: ScenarioContext
): Promise<StampedeResult> => {
    const { instances, readsPerInstance } = stampedeSize;
    const started = new Set<number>();
    const everyInstanceStarted = Promise.withResolvers<void>();
    const markStarted = (index: number): void => {
        started.add(index);
        if (started.size === instances) {
            everyInstanceStarted.resolve();
        }
    };
    const release = Promise.withResolvers<void>();
    let loads = 0;

    return withInstances(
        library,
        context,
        Array.from({ length: instances }, (_, index) => ({
            onWait: () => {
                markStarted(index);
            },
            leaseMs: stampedeLeaseMs(context.stallMs),
        })),
        async opened => {
            const reads = opened.flatMap((instance, index) =>
                Array.from({ length: readsPerInstance }, async () =>
                    instance.get('stampede', async () => {
                        loads++;
                        markStarted(index);
                        await release.promise;
                        return 'loaded';
                    })
                )
            );
            await settle(everyInstanceStarted.promise, context.stallMs);
            release.resolve();
            const settled = await Promise.all(
                reads.map(async read => settle(read, context.stallMs))
            );
            return {
                loads,
                reads: reads.length,
                returned: settled.filter(
                    read => read.outcome === 'resolved' && read.value === 'loaded'
                ).length,
            };
        }
    );
};

/**
 * What reads return around an invalidation that lands while a load is running.
 */
export interface InvalidationResult {
    /**
     * What the read that was loading returned: the row as it was when it read it.
     */
    readonly inFlightRead: 'new' | 'old';
    /**
     * What the next read returned: `new` if it loaded again, `old` if the load from before the change was cached.
     */
    readonly nextRead: 'new' | 'old';
}

/**
 * One instance misses and reads the row, then, before its load returns, another changes the row and invalidates the
 * key. Then the load returns, and the second instance reads the key.
 *
 * @param library - what to run
 * @param context - where it runs
 * @returns what each read returned
 */
export const invalidation = async (
    library: Library,
    context: ScenarioContext
): Promise<InvalidationResult> => {
    let row: 'new' | 'old' = 'old';
    const loadStarted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const load = async (): Promise<'new' | 'old'> => {
        const read = row;
        loadStarted.resolve();
        await release.promise;
        return read;
    };

    return withInstances(library, context, [{}, {}], async ([reader, writer]) => {
        const inFlight = reader!.get('invalidation', load);
        await within(loadStarted.promise, context.stallMs);
        row = 'new';
        await within(writer!.invalidate('invalidation'), context.stallMs);
        release.resolve();
        return {
            inFlightRead: (await within(inFlight, context.stallMs)) as 'new' | 'old',
            nextRead: (await within(writer!.get('invalidation', load), context.stallMs)) as
                | 'new'
                | 'old',
        };
    });
};

/**
 * What the next read does after the instance loading a key crashes.
 */
export interface CrashResult {
    /**
     * Milliseconds from the crashed instance starting its read to the next read starting its load, rounded down.
     * lease-cache's lease, taken by the crashed read, runs out `leaseMs` after it started.
     */
    readonly loadDelayMs: number;
    /**
     * Whether what it loaded was cached for the read after it.
     */
    readonly cached: boolean;
}

/**
 * One instance misses a key and starts loading it, then crashes (its connection closes, and its load never returns).
 * Then another instance reads the key, twice.
 *
 * @param library - what to run
 * @param context - where it runs
 * @returns how long after the crashed read the next one loaded, and whether it cached its value
 */
export const crash = async (library: Library, context: ScenarioContext): Promise<CrashResult> => {
    const holderLoading = Promise.withResolvers<void>();
    return withInstances(library, context, [{}, {}], async ([holder, next]) => {
        // Before the read, so lease-cache's lease can't be taken before it
        const holderReadAt = performance.now();
        // Never settles, as its load never returns
        void holder!.get('crash', async () => {
            holderLoading.resolve();
            return new Promise<string>(ignore);
        });
        await within(holderLoading.promise, context.stallMs);
        await holder!.close();

        let loadedAt = Number.NaN;
        await within(
            next!.get('crash', async () => {
                loadedAt = performance.now();
                return 'loaded';
            }),
            context.stallMs
        );
        const again = await within(
            next!.get('crash', async () => 'loaded again'),
            context.stallMs
        );
        return {
            loadDelayMs: Math.floor(loadedAt - holderReadAt),
            cached: again === 'loaded',
        };
    });
};

/**
 * What a read and an invalidation do while Valkey is down.
 */
export interface UnavailableResult {
    readonly read: Outcome<string>;
    /**
     * Times the read loaded.
     */
    readonly loads: number;
    readonly invalidate: Outcome<void>;
}

/**
 * An instance whose Valkey refuses every connection reads a key, then invalidates it. Each client is set to reject a
 * command while disconnected, rather than queue it until Valkey is back, so this shows what the library does with
 * the error.
 *
 * @param library - what to run
 * @param context - where it runs
 * @returns how the read and the invalidation settled
 */
export const unavailable = async (
    library: Library,
    context: ScenarioContext
): Promise<UnavailableResult> => {
    const url = await unreachableUrl();
    let loads = 0;
    return withInstances(library, context, [{ url }], async ([instance]) => {
        const read = await settle(
            instance!.get('unavailable', async () => {
                loads++;
                return 'loaded';
            }),
            context.stallMs
        );
        return {
            read,
            loads,
            invalidate: await settle(instance!.invalidate('unavailable'), context.stallMs),
        };
    });
};

/**
 * Commands Valkey runs for one read.
 */
export interface CommandsResult {
    readonly miss: number;
    readonly hit: number;
}

/**
 * One instance, once connected, misses a key, then hits it, with nothing else reading it. Counts the commands Valkey
 * runs for each on its connection, including those inside a script.
 *
 * @param library - what to run
 * @param context - where it runs
 * @returns commands for the miss and the hit
 * @rejects {Error} When the second read loads again
 */
export const commands = async (
    library: Library,
    context: ScenarioContext
): Promise<CommandsResult> => {
    const counter = await commandCounter(context.url);
    const name = `${context.prefix}:commands`;
    try {
        return await withInstances(library, context, [{ name }], async ([instance]) => {
            // Connects, for a library that connects on its first command
            await within(
                instance!.get('commands-connect', async () => 'loaded'),
                context.stallMs
            );
            const before = await counter.count(name);
            await within(
                instance!.get('commands', async () => 'loaded'),
                context.stallMs
            );
            const afterMiss = await counter.count(name);
            await within(
                instance!.get('commands', async () => {
                    // Its commands would be reported as a hit's
                    throw new Error('Loaded a value it had just cached');
                }),
                context.stallMs
            );
            const afterHit = await counter.count(name);
            return { miss: afterMiss - before, hit: afterHit - afterMiss };
        });
    } finally {
        counter.close();
    }
};
