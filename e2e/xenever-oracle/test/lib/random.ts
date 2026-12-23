/**
 * The states of the generator are the integers from 1 up to it. It is prime.
 */
const modulus = 2 ** 31 - 1;

/**
 * Random choices that are the same on every run: a
 * [Lehmer generator](https://en.wikipedia.org/wiki/Lehmer_random_number_generator) with the parameters of C++'s
 * `minstd_rand`.
 */
export class Random {
    #state: number;

    /**
     * @param seed - an integer from 0, which decides every choice
     */
    public constructor(seed: number) {
        this.#state = seed + 1;
        // Seeds beside each other start with numbers beside each other.
        this.below(1);
        this.below(1);
    }

    /**
     * An integer.
     *
     * @param limit - how many there are to choose from
     * @returns one from 0 up to, not including, `limit`
     */
    public below(limit: number): number {
        this.#state = (this.#state * 48_271) % modulus;
        return Math.floor(((this.#state - 1) / (modulus - 1)) * limit);
    }

    /**
     * Whether something that happens some of the time does.
     *
     * @param percent - how often
     * @returns whether it does this time
     */
    public chance(percent: number): boolean {
        return this.below(100) < percent;
    }

    /**
     * One of a list.
     *
     * @param items - at least one
     * @returns one of them
     */
    public pick<T>(items: readonly T[]): T {
        return items[this.below(items.length)]!;
    }

    /**
     * A list in another order.
     *
     * @param items - in any order
     * @returns a shuffled copy
     */
    public shuffle<T>(items: readonly T[]): T[] {
        return items
            .map(item => ({ item, rank: this.below(modulus) }))
            .toSorted((a, b) => a.rank - b.rank)
            .map(({ item }) => item);
    }

    /**
     * A list of a few things.
     *
     * @param min - the fewest there may be
     * @param max - the most
     * @param make - makes one, given its index
     * @returns what was made
     */
    public several<T>(min: number, max: number, make: (index: number) => T): T[] {
        return Array.from({ length: min + this.below(max - min + 1) }, (_, index) => make(index));
    }
}
