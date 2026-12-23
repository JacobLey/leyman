import * as fc from 'fast-check';

/**
 * Draws the parts of a random policy or case, one after another, so a later part can depend on the ones before it.
 */
export class Draw {
    readonly #generate: fc.GeneratorValue;

    public constructor(generate: fc.GeneratorValue) {
        this.#generate = generate;
    }

    /**
     * Draws an integer.
     *
     * @param max - the most it may be
     * @param min - the least it may be
     * @returns the integer
     */
    public upTo(max: number, min = 0): number {
        return this.#generate(fc.integer, { min, max });
    }

    /**
     * Decides something that is true some of the time.
     *
     * @param percent - how often, out of 100
     * @returns whether it is, this time
     */
    public chance(percent: number): boolean {
        return this.upTo(99) < percent;
    }

    public pick<T>(items: readonly T[]): T {
        return items[this.upTo(items.length - 1)]!;
    }

    /**
     * Picks some of the items, in their order.
     *
     * @param items - what to pick from
     * @param percent - how likely each is to be picked, out of 100
     * @returns the items picked, possibly none
     */
    public some<T>(items: readonly T[], percent = 50): T[] {
        return items.filter(() => this.chance(percent));
    }

    public shuffle<T>(items: readonly T[]): T[] {
        return this.#generate(fc.shuffledSubarray<T>, [...items], {
            minLength: items.length,
            maxLength: items.length,
        });
    }

    /**
     * Draws a list, of a random length.
     *
     * @param max - its longest length
     * @param item - draws one item, given its index
     * @param min - its shortest length
     * @returns the items
     */
    public list<T>(max: number, item: (index: number) => T, min = 0): T[] {
        return Array.from({ length: this.upTo(max, min) }, (_, index) => item(index));
    }
}
