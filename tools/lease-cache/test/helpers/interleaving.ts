import type { Redis } from 'ioredis';
import type { LeaseCacheConnection } from 'lease-cache';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { LeaseCache } from 'lease-cache';

/**
 * What happens in a run, in an order each run picks.
 */
export interface Scenario {
    /**
     * How many reads each process makes. Reads in one process share a `LeaseCache`.
     */
    readonly processes: readonly number[];
    /**
     * How many times the row changes, each followed by an invalidation.
     */
    readonly changes?: number;
    /**
     * How many leases run out early.
     */
    readonly expiries?: number;
    /**
     * How many commands are sent again after they ran, as a client does when the connection drops before the reply.
     */
    readonly resends?: number;
    readonly waitMs: number;
}

export interface Run {
    /**
     * What happened, in order.
     */
    readonly log: readonly string[];
    /**
     * What went wrong.
     */
    readonly problems: readonly string[];
    readonly loads: number;
    /**
     * How many choices there were at each step, and the one taken.
     */
    readonly steps: readonly { readonly choices: number; readonly chosen: number }[];
}

interface Step {
    readonly label: string;
    readonly isResend?: boolean;
    readonly take: () => Promise<void> | void;
}

const settled = async (): Promise<void> =>
    new Promise(resolve => {
        setImmediate(resolve);
    });

/**
 * Runs a scenario on Valkey, one step at a time: nothing happens until it is chosen. The timers of `mock.timers` have
 * to be enabled.
 *
 * @param valkey - connection to run on
 * @param scenario - what happens
 * @param choose - picks a step, given how many there are and how many were taken before
 * @returns what happened
 */
export const explore = async (
    valkey: Redis,
    { processes, changes = 0, expiries = 0, resends = 0, waitMs }: Scenario,
    choose: (choices: number, step: number) => number
): Promise<Run> => {
    const prefix = `test-${randomUUID()}`;
    const tag = '{key}';
    const tagged = `${prefix}:${tag}`;
    const [valueKey, leaseKey] = [`${tagged}:value`, `${tagged}:lease`];
    // Each is one thing waiting to happen, with the ways it can
    const pending = new Set<readonly Step[]>();
    const log: string[] = [];
    const problems: string[] = [];
    const steps: { choices: number; chosen: number }[] = [];
    const left = { expiries, resends };
    // The row, and the last change readers were told of
    const row = { version: 0, invalidated: 0 };
    let loads = 0;
    const state = {
        isLeased: false,
        // Whether a sleeping reader could find something new
        hasChanged: false,
        isDone: false,
    };

    /**
     * Waits for the run to choose this.
     *
     * @param label - what then happens
     */
    const turn = async (label: string): Promise<void> =>
        new Promise(resolve => {
            pending.add([{ label, take: resolve }]);
        });

    const connectionOf = (name: string): LeaseCacheConnection => ({
        eval: async (script, numKeys, ...args) =>
            new Promise((resolve, reject) => {
                const run = async (times: number): Promise<void> => {
                    try {
                        let reply: unknown;
                        for (let i = 0; i < times; i++) {
                            reply = await valkey.eval(script, numKeys, ...args);
                        }
                        const isLeased = (await valkey.exists(leaseKey)) === 1;
                        if (name === 'writer' || isLeased !== state.isLeased) {
                            state.hasChanged = true;
                        }
                        state.isLeased = isLeased;
                        const cached = await valkey.get(valueKey);
                        if (cached !== null && Number(cached) < row.invalidated) {
                            problems.push(`Cached ${cached} after ${row.invalidated}`);
                        }
                        resolve(reply);
                    } catch (error) {
                        reject(new Error(`${name} command failed`, { cause: error }));
                    }
                };
                pending.add([
                    { label: `${name} command`, take: async () => run(1) },
                    {
                        label: `${name} command, sent twice`,
                        isResend: true,
                        take: async () => {
                            left.resends--;
                            await run(2);
                        },
                    },
                ]);
            }),
    });

    const cacheOf = (name: string): LeaseCache =>
        new LeaseCache({
            connection: connectionOf(name),
            ttlMs: 60_000,
            leaseMs: 60_000,
            pollMs: 1,
            prefix,
            waitMs,
        });

    const read = async (cache: LeaseCache, name: string): Promise<void> => {
        await turn(`${name} starts`);
        const { invalidated } = row;
        const { value, source } = await cache.read('key', async () => {
            loads++;
            await turn(`${name} reads the row`);
            const { version } = row;
            await turn(`${name} loaded`);
            return version;
        });
        log.push(`${name}: ${value} (${source})`);
        if (value < invalidated) {
            problems.push(`${name} got ${value} (${source}), but started after ${invalidated}`);
        }
    };
    const write = async (): Promise<void> => {
        const cache = cacheOf('writer');
        for (let version = 1; version <= changes; version++) {
            await turn('writer changes the row');
            row.version = version;
            await cache.invalidate('key');
            row.invalidated = version;
        }
    };

    const everyone = Promise.all([
        ...processes.flatMap((reads, process) => {
            const cache = cacheOf(`process ${process}`);
            return Array.from({ length: reads }, async (_, i) => read(cache, `${process}.${i}`));
        }),
        write(),
    ]);
    const running = (async () => {
        try {
            await everyone;
        } finally {
            state.isDone = true;
        }
    })();

    for (;;) {
        await settled();
        if (state.isDone) {
            break;
        }
        const choices = [...pending]
            .flat()
            .filter(({ isResend = false }) => !isResend || left.resends > 0);
        if (state.hasChanged) {
            choices.push({
                label: 'pollMs passes',
                take: () => {
                    state.hasChanged = false;
                    mock.timers.tick(1);
                },
            });
        }
        if (state.isLeased && left.expiries > 0) {
            choices.push({
                label: 'lease runs out',
                take: async () => {
                    left.expiries--;
                    await valkey.del(leaseKey);
                    state.isLeased = false;
                    state.hasChanged = true;
                },
            });
        }
        if (choices.length === 0) {
            problems.push('Every reader waits, and nobody loads');
            return { log, problems, loads, steps };
        }
        const chosen = choose(choices.length, steps.length);
        const step = choices[chosen]!;
        steps.push({ choices: choices.length, chosen });
        log.push(step.label);
        for (const ways of pending) {
            if (ways.includes(step)) {
                pending.delete(ways);
            }
        }
        await step.take();
    }
    await running;
    return { log, problems, loads, steps };
};

/**
 * Runs a scenario in every order there is.
 *
 * @param valkey - connection to run on
 * @param scenario - what happens
 * @yields {Run} What happened in each
 */
export const everyOrder = async function* (valkey: Redis, scenario: Scenario): AsyncGenerator<Run> {
    let path: number[] | null = [];
    while (path) {
        const previous: readonly number[] = path;
        const run = await explore(valkey, scenario, (_, step) => previous[step] ?? 0);
        yield run;
        // The last step with a choice not taken yet, and that choice
        const last = run.steps.findLastIndex(({ choices, chosen }) => chosen + 1 < choices);
        path =
            last === -1
                ? null
                : run.steps
                      .slice(0, last + 1)
                      .map(({ chosen }, step) => (step === last ? chosen + 1 : chosen));
    }
};

/**
 * Runs a scenario in orders picked at random, the same ones every time.
 *
 * @param valkey - connection to run on
 * @param scenario - what happens
 * @param runs - how many
 * @yields {Run} What happened in each
 */
export const someOrders = async function* (
    valkey: Redis,
    scenario: Scenario,
    runs: number
): AsyncGenerator<Run> {
    // Park-Miller: enough to vary the order
    let seed = 1;
    for (let i = 0; i < runs; i++) {
        yield await explore(valkey, scenario, choices => {
            seed = (seed * 48_271) % 2_147_483_647;
            return seed % choices;
        });
    }
};
