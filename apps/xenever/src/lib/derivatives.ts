/**
 * Matching a sequence against a regular expression, by what is left of the expression after each item: its derivative
 * ([Brzozowski 1964](https://doi.org/10.1145/321239.321249)), with counted repetition and XSD's `all` group as terms
 * of their own. What an item may match is up to the caller, so this matches both the children of an element against a
 * content model, and the characters of a value against a pattern.
 *
 * A derivative is a set of terms, each one way to go on, as
 * [Antimirov 1996](https://doi.org/10.1016/0304-3975(95)00182-4) splits it. An expression only has so many of those,
 * whatever it is matched against, so matching takes time in proportion to the length of the sequence. Unlike
 * backtracking it reads each item once, and unlike an automaton it makes only the states it meets.
 */

/**
 * A regular expression over symbols, before matching.
 *
 * @template S - what its symbols are
 */
export type Expression<S extends MatchSymbol = MatchSymbol> =
    | { readonly kind: 'all'; readonly parts: readonly AllPart<S>[]; readonly optional: boolean }
    | { readonly kind: 'choice'; readonly items: readonly Expression<S>[] }
    | {
          readonly kind: 'repeat';
          readonly item: Expression<S>;
          readonly min: number;
          readonly max: number;
      }
    | { readonly kind: 'sequence'; readonly items: readonly Expression<S>[] }
    | { readonly kind: 'symbol'; readonly symbol: S };

/**
 * What one item of a sequence may match.
 */
export interface MatchSymbol {
    /**
     * Identifies the symbol in its expression.
     */
    readonly id: string;
}

/**
 * A member of an `all` group: a symbol and how many times it occurs, in any order.
 *
 * @template S - what the symbol is
 */
export interface AllPart<S extends MatchSymbol = MatchSymbol> {
    readonly symbol: S;
    readonly min: number;
    readonly max: number;
}

/**
 * The symbols of an expression.
 *
 * @template S - what the symbols are
 * @param expression - to look in
 * @yields {MatchSymbol} each in the order written, once for each time it occurs
 */
export const symbolsOf = function* <S extends MatchSymbol>(
    expression: Expression<S>
): Generator<S, void> {
    switch (expression.kind) {
        case 'symbol': {
            yield expression.symbol;
            break;
        }
        case 'repeat': {
            yield* symbolsOf(expression.item);
            break;
        }
        case 'all': {
            yield* expression.parts.values().map(({ symbol }) => symbol);
            break;
        }
        case 'choice':
        case 'sequence': {
            for (const item of expression.items) {
                yield* symbolsOf(item);
            }
            break;
        }
        // No default
    }
};

/**
 * An item of a sequence, as the symbols it matches.
 */
export interface Item {
    /**
     * Identifies the set of symbols.
     */
    readonly key: string;
    readonly ids: ReadonlySet<string>;
}

type Node =
    | { readonly t: 'all'; readonly parts: readonly AllPart[]; readonly counts: readonly number[] }
    | { readonly t: 'alt'; readonly items: readonly Term[] }
    | { readonly t: 'empty' }
    | { readonly t: 'fail' }
    | { readonly t: 'repeat'; readonly item: Term; readonly min: number; readonly max: number }
    | { readonly t: 'seq'; readonly head: Term; readonly tail: Term }
    | { readonly t: 'symbol'; readonly id: string };

/**
 * An expression as it is being matched, interned: equal terms are the same object, so derivatives can be cached by
 * term. A sequence is a term and the rest of the sequence, so moving on along it makes no new terms.
 */
export interface Term {
    readonly id: number;
    readonly node: Node;
    /**
     * Whether the sequence may end here.
     */
    readonly nullable: boolean;
    /**
     * Whether it has a counter with a range at its own level, so that it may contain another way to go on.
     */
    readonly flexible: boolean;
}

/**
 * The symbols a term itself may match next, and the terms inside it that say which others may.
 */
interface Next {
    readonly ids: readonly string[];
    readonly inside: readonly Term[];
}

/**
 * Where to look for the symbols that may come next in a term.
 *
 * @param term - what is left to match
 * @param term.node - what it is
 * @returns the ids of those in it, and the terms inside it to look in
 */
const nextIn = ({ node }: Term): Next => {
    let next: Next = { ids: [], inside: [] };
    switch (node.t) {
        case 'symbol': {
            next = { ids: [node.id], inside: [] };
            break;
        }
        case 'seq': {
            next = { ids: [], inside: node.head.nullable ? [node.head, node.tail] : [node.head] };
            break;
        }
        case 'alt': {
            next = { ids: [], inside: node.items };
            break;
        }
        case 'repeat': {
            next = { ids: [], inside: [node.item] };
            break;
        }
        case 'all': {
            const left = node.parts.filter((part, index) => node.counts[index]! < part.max);
            next = { ids: left.map(part => part.symbol.id), inside: [] };
            break;
        }
        case 'empty':
        case 'fail': {
            // Neither the empty nor the failed term expects anything.
            break;
        }
        // No default
    }
    return next;
};

/**
 * The symbols that may come next.
 *
 * @param term - what is left to match
 * @returns their ids
 */
export const nextSymbols = (term: Term): ReadonlySet<string> => {
    const symbols = new Set<string>();
    const seen = new Set<Term>();
    const pending = [term];
    for (let current = pending.pop(); current; current = pending.pop()) {
        if (seen.has(current)) {
            continue;
        }

        seen.add(current);
        const { ids, inside } = nextIn(current);
        for (const id of ids) {
            symbols.add(id);
        }
        pending.push(...inside);
    }
    return symbols;
};

/**
 * How much may be kept beyond twice what the expression itself takes, in characters of the keys things are kept by.
 */
const spareCache = 65_536;

/**
 * An expression, ready to match sequences: interns its terms and caches their derivatives. It is as long-lived as the
 * schema it is of, and sequences decide which terms it meets, of which counts and `all` groups have no end, so it
 * drops what it keeps once that is more than the expression needs. Nothing depends on it but speed.
 */
export class Derivatives {
    readonly #interned = new Map<string, Term>();
    readonly #derivatives = new Map<Term, Map<string, Term>>();
    readonly #allGroups = new Map<readonly AllPart[], number>();
    readonly #empty: Term = { id: 0, nullable: true, flexible: false, node: { t: 'empty' } };
    readonly #fail: Term = { id: 1, nullable: false, flexible: false, node: { t: 'fail' } };
    readonly #maxCached: number;
    #cached = 0;
    /**
     * Id of the next term. Ids are never used again, as a term outlives the cache while it is matched.
     */
    #nextId = 2;

    /**
     * What to match before any item.
     */
    public readonly start: Term;

    /**
     * @param expression - matches the sequences wanted, whole
     */
    public constructor(expression: Expression) {
        this.start = this.#build(expression);
        this.#maxCached = this.#cached * 2 + spareCache;
    }

    /**
     * What is left to match after an item.
     *
     * @param term - what is left to match before it
     * @param item - what comes next
     * @returns the derivative, failed (see {@link isFailed}) when the item can't come next
     */
    public after(term: Term, item: Item): Term {
        const known = this.#derivatives.get(term)?.get(item.key);
        if (known) {
            return known;
        }
        if (this.#cached > this.#maxCached) {
            this.#interned.clear();
            this.#derivatives.clear();
            this.#cached = 0;
        }
        const derived = this.#derive(term, item.ids, new Map());
        const cached = this.#derivatives.get(term) ?? new Map<string, Term>();
        this.#derivatives.set(term, cached.set(item.key, derived));
        this.#cached += item.key.length;
        return derived;
    }

    /**
     * Whether nothing can match any more.
     *
     * @param term - what is left to match
     * @returns whether it is failed
     */
    public isFailed(term: Term): boolean {
        return term === this.#fail;
    }

    #intern(key: string, node: Node, isNullable: boolean, isFlexible = false): Term {
        let term = this.#interned.get(key);
        if (!term) {
            term = { id: this.#nextId, nullable: isNullable, flexible: isFlexible, node };
            this.#nextId += 1;
            this.#interned.set(key, term);
            this.#cached += key.length;
        }
        return term;
    }

    #build(expression: Expression): Term {
        let built: Term;
        switch (expression.kind) {
            case 'symbol': {
                const { id } = expression.symbol;
                built = this.#intern(`s${id}`, { t: 'symbol', id }, false);
                break;
            }
            case 'sequence': {
                const items = expression.items.map(item => this.#build(item));
                built = this.#empty;
                for (const item of items.toReversed()) {
                    built = this.#seq(item, built);
                }
                break;
            }
            case 'choice': {
                built = this.#alt(expression.items.map(item => this.#build(item)));
                break;
            }
            case 'repeat': {
                built = this.#repeat(this.#build(expression.item), expression.min, expression.max);
                break;
            }
            case 'all': {
                const { parts, optional } = expression;
                const all = this.#all(
                    parts,
                    parts.map(() => 0)
                );
                built = optional ? this.#alt([this.#empty, all]) : all;
                break;
            }
            // No default
        }
        return built;
    }

    #seq(head: Term, tail: Term): Term {
        if (head === this.#fail || tail === this.#fail) {
            return this.#fail;
        }
        if (head === this.#empty) {
            return tail;
        }
        if (tail === this.#empty) {
            return head;
        }
        return this.#intern(
            `q${head.id},${tail.id}`,
            { t: 'seq', head, tail },
            head.nullable && tail.nullable,
            head.flexible || tail.flexible
        );
    }

    /**
     * What follows a derivative: each of its ways to go on, and then the rest. Written as one sequence from left to
     * right, so that ways that are equal are one term.
     *
     * @param derived - a derivative
     * @param tail - what is left after it
     * @returns the derivative of the two together
     */
    #then(derived: Term, tail: Term): Term {
        const ways = derived.node.t === 'alt' ? derived.node.items : [derived];
        return this.#alt(
            ways.map(way => {
                const heads: Term[] = [];
                let rest = way;
                while (rest.node.t === 'seq') {
                    heads.push(rest.node.head);
                    rest = rest.node.tail;
                }
                let joined = this.#seq(rest, tail);
                for (const head of heads.toReversed()) {
                    joined = this.#seq(head, joined);
                }
                return joined;
            })
        );
    }

    #alt(terms: readonly Term[]): Term {
        const candidates = new Set(
            terms.flatMap(term => (term.node.t === 'alt' ? term.node.items : [term]))
        );
        candidates.delete(this.#fail);
        // A branch whose language another branch contains adds nothing. Dropping it keeps a derivative whose
        // branches differ only in how many occurrences their counters allow from growing with every item: in
        // `((a+){1,100000000}){1,100000}`, each `a` would otherwise add a branch per counter value.
        const flexible = candidates
            .values()
            .filter(item => item.flexible)
            .toArray();
        const items = candidates
            .values()
            .filter(item => flexible.every(other => other === item || !this.#subsumes(other, item)))
            .toArray()
            .toSorted((a, b) => a.id - b.id);
        if (items.length === 0) {
            return this.#fail;
        }
        if (items.length === 1) {
            return items[0]!;
        }
        return this.#intern(
            `a${items.map(item => item.id).join(',')}`,
            { t: 'alt', items },
            items.some(item => item.nullable)
        );
    }

    /**
     * Whether a term's language contains another's, by structure alone: equal terms, repetitions of one term
     * where the counts of one range over the other's, and sequences where the first term and the rest each contain
     * the other's (concatenation preserves containment). Sound, not complete: a `false` only keeps a redundant
     * branch.
     *
     * @param outer - the term that may contain
     * @param inner - the term that may be contained
     * @returns whether `outer` matches every sequence `inner` matches
     */
    #subsumes(outer: Term, inner: Term): boolean {
        let [large, small] = [outer, inner];
        while (large !== small && large.node.t === 'seq' && small.node.t === 'seq') {
            if (!this.#subsumes(large.node.head, small.node.head)) {
                return false;
            }
            [large, small] = [large.node.tail, small.node.tail];
        }
        if (large === small) {
            return true;
        }
        if (large.node.t !== 'repeat') {
            return false;
        }
        const { item, min, max } = large.node;
        return small.node.t === 'repeat' && small.node.item === item
            ? min <= small.node.min && small.node.max <= max
            : small === item && min <= 1;
    }

    #repeat(item: Term, min: number, max: number): Term {
        if (max === 0 || item === this.#empty) {
            return this.#empty;
        }
        if (item === this.#fail) {
            return min === 0 ? this.#empty : this.#fail;
        }
        if (min === 1 && max === 1) {
            return item;
        }
        return this.#intern(
            `r${item.id},${min},${max}`,
            { t: 'repeat', item, min, max },
            min === 0 || item.nullable,
            min !== max
        );
    }

    #all(parts: readonly AllPart[], counts: readonly number[]): Term {
        let group = this.#allGroups.get(parts);
        if (group === undefined) {
            group = this.#allGroups.size;
            this.#allGroups.set(parts, group);
        }
        return this.#intern(
            `l${group}:${counts.join(',')}`,
            { t: 'all', parts, counts },
            parts.every((part, index) => counts[index]! >= part.min)
        );
    }

    /**
     * Works out the derivative of a term.
     *
     * @param term - what is left to match
     * @param ids - of the symbols the next item matches
     * @param done - derivatives of the terms inside it so far, as terms share the terms inside them
     * @returns what is left after the item, failed when it can't come next
     */
    #derive(term: Term, ids: ReadonlySet<string>, done: Map<Term, Term>): Term {
        const { node } = term;
        let derived = done.get(term);
        if (derived) {
            return derived;
        }
        switch (node.t) {
            case 'symbol': {
                derived = ids.has(node.id) ? this.#empty : this.#fail;
                break;
            }
            case 'seq': {
                // Any term may match the item that those before it may leave out. Sequences are as long as a
                // schema likes, so this loops along them.
                const branches: Term[] = [];
                let rest: Term = term;
                while (rest.node.t === 'seq') {
                    const { head, tail }: { readonly head: Term; readonly tail: Term } = rest.node;
                    const next = this.#derive(head, ids, done);
                    if (next !== this.#fail) {
                        branches.push(this.#then(next, tail));
                    }
                    rest = head.nullable ? tail : this.#fail;
                }
                derived = this.#alt([...branches, this.#derive(rest, ids, done)]);
                break;
            }
            case 'alt': {
                derived = this.#alt(node.items.map(item => this.#derive(item, ids, done)));
                break;
            }
            case 'repeat': {
                // One more occurrence starts: what is left of it, then the remaining occurrences.
                const { item, min, max } = node;
                derived = this.#derive(item, ids, done);
                if (derived !== this.#fail) {
                    derived = this.#then(
                        derived,
                        this.#repeat(item, Math.max(min - 1, 0), max - 1)
                    );
                }
                break;
            }
            case 'all': {
                derived = this.#alt(
                    node.parts.map((part, index) =>
                        ids.has(part.symbol.id) && node.counts[index]! < part.max
                            ? this.#all(
                                  node.parts,
                                  node.counts.map((count, countIndex) =>
                                      countIndex === index ? count + 1 : count
                                  )
                              )
                            : this.#fail
                    )
                );
                break;
            }
            case 'empty':
            case 'fail': {
                derived = this.#fail;
                break;
            }
            // No default
        }
        done.set(term, derived);
        return derived;
    }
}
