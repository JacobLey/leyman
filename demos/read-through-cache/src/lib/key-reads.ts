/**
 * What is known about a key while an instance reads it.
 */
interface KeyState {
    /**
     * How many reads and loads of the key are running. Nothing is kept about a key without any.
     */
    running: number;
    /**
     * How often the key was dropped since.
     */
    drops: number;
    /**
     * The last value that was loaded but not cached.
     */
    uncached?: { readonly order: number; readonly value: unknown };
}

/**
 * A read or a load of a key, from when it starts until it is disposed.
 */
export interface KeyRead extends Disposable {
    /**
     * Whether the key was dropped since this started, by this instance or, with a synced memory tier, by any other.
     * What was read before may then be outdated, and nothing drops a copy made of it now.
     */
    readonly wasDropped: () => boolean;
    /**
     * A value that was loaded but not cached, by a load that started after this did. It is then as fresh as one this
     * would load itself.
     */
    readonly uncached: () => { readonly value: unknown } | undefined;
    /**
     * Shares a value that wasn't cached with the reads waiting for one.
     */
    readonly share: (value: unknown) => void;
}

/**
 * Keeps track of the keys an instance is reading. BentoCache lets one read of a key load at a time, and the others
 * find what it cached. They need another way to find what it didn't.
 */
export class KeyReads {
    readonly #keys = new Map<string, KeyState>();
    // Orders the starts of reads and loads
    #order = 0;

    /**
     * Starts tracking a read or a load.
     *
     * @param key - Key that is read or loaded
     * @returns The read, to dispose once done
     */
    public start(key: string): KeyRead {
        const state: KeyState = this.#keys.get(key) ?? { running: 0, drops: 0 };
        this.#keys.set(key, state);
        state.running++;
        this.#order++;
        const order = this.#order;
        const dropsBefore = state.drops;
        return {
            wasDropped: () => state.drops !== dropsBefore,
            uncached: () =>
                state.uncached && state.uncached.order > order ? state.uncached : undefined,
            share: value => {
                state.uncached = { order, value };
            },
            [Symbol.dispose]: () => {
                state.running--;
                if (state.running === 0) {
                    this.#keys.delete(key);
                }
            },
        };
    }

    /**
     * Notes that a key was expired or invalidated.
     *
     * @param key - Key that was dropped
     */
    public drop(key: string): void {
        const state = this.#keys.get(key);
        if (state) {
            state.drops++;
        }
    }
}
