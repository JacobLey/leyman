import type { AllPart, Expression, Item, MatchSymbol, Term } from '#internal/lib/derivatives.js';
import { Derivatives, nextSymbols, symbolsOf } from '#internal/lib/derivatives.js';

/**
 * Something a child element may match: an element declaration, by expanded name, or a wildcard, by namespace.
 */
export interface ModelSymbol extends MatchSymbol {
    /**
     * Identifies the symbol in its model. For an element, the expanded name of the children it matches.
     */
    readonly id: string;
    /**
     * How errors name what was expected, e.g. `` `item` ``.
     */
    readonly label: string;
    /**
     * Which namespaces a wildcard matches children of, which it only does where no element declaration can. `null` for
     * an element.
     */
    readonly allows: ((namespace: string | null) => boolean) | null;
    /**
     * Whether no child matches it: an abstract element, or a wildcard allowing no namespace. Errors don't name
     * it as expected.
     */
    readonly matchesNothing: boolean;
}

/**
 * A child element, by name.
 */
export interface ModelChild {
    /**
     * Expanded name (see `expandedName`).
     */
    readonly name: string;
    readonly namespace: string | null;
}

/**
 * The model after a child, and whether a wildcard matched it.
 */
export interface Derived {
    readonly term: Term;
    readonly isWildcard: boolean;
}

/**
 * A content model before matching: a tree of particles.
 */
export type Pattern = Expression<ModelSymbol>;

/**
 * A particle of an `all` group.
 */
export type ModelAllPart = AllPart<ModelSymbol>;

/**
 * A content model, ready to match children. A child no term can match is an error at that child, and a term left that
 * doesn't accept the end is an error at the parent. It needs no Unique Particle Attribution.
 */
export class ContentModel {
    readonly #derivatives: Derivatives;
    /**
     * Symbols by id, in model order.
     */
    readonly #symbols: ReadonlyMap<string, ModelSymbol>;
    /**
     * What a child is by its name, for the names of elements.
     */
    readonly #elements: ReadonlyMap<string, Item>;
    readonly #wildcards: readonly ModelSymbol[];

    /**
     * The model before any child.
     */
    public readonly start: Term;

    /**
     * @param pattern - particles of the content model
     */
    public constructor(pattern: Pattern) {
        this.#derivatives = new Derivatives(pattern);
        this.start = this.#derivatives.start;
        this.#symbols = new Map(symbolsOf(pattern).map(symbol => [symbol.id, symbol]));
        const symbols = this.#symbols.values().toArray();
        this.#elements = new Map(
            symbols
                .filter(symbol => symbol.allows === null && !symbol.matchesNothing)
                .map(({ id }) => [id, { key: id, ids: new Set([id]) }])
        );
        this.#wildcards = symbols.filter(symbol => symbol.allows !== null);
    }

    /**
     * The model after a child, or a failed term (see {@link isFailed}) when the child can't come next. A child
     * that an element declaration can match next is matched by it, not by a wildcard: XSD 1.1 resolves that
     * competition in favor of the element
     * ([XSD 1.1 Part 1 §3.8.6.4](https://www.w3.org/TR/xmlschema11-1/#cos-nonambig)).
     *
     * @param term - model before the child
     * @param child - its name
     * @returns the model after it, and whether a wildcard matched it
     */
    public derive(term: Term, child: ModelChild): Derived {
        const element = this.#elements.get(child.name);
        if (element) {
            const derived = this.#derivatives.after(term, element);
            if (!this.isFailed(derived)) {
                return { term: derived, isWildcard: false };
            }
        }
        // By the wildcards that match the child, not by its name, which may be any.
        const ids = this.#wildcardsFor(child).map(({ id }) => id);
        const derived = this.#derivatives.after(term, { key: ids.join(' '), ids: new Set(ids) });
        return { term: derived, isWildcard: true };
    }

    /**
     * Whether no child can follow.
     *
     * @param term - a model
     * @returns whether it is failed
     */
    public isFailed(term: Term): boolean {
        return this.#derivatives.isFailed(term);
    }

    /**
     * Labels of what may come next, for errors.
     *
     * @param term - the model so far
     * @returns labels of the symbols that may come next, in model order, without repeats
     */
    public expectedLabels(term: Term): readonly string[] {
        const next = nextSymbols(term);
        return [
            ...new Set(
                this.#symbols
                    .values()
                    .filter(symbol => next.has(symbol.id) && !symbol.matchesNothing)
                    .map(symbol => symbol.label)
            ),
        ];
    }

    /**
     * The wildcards that may match a child next: for a child {@link derive} matched by a wildcard, those it may have
     * matched. Unique Particle Attribution makes that one wildcard, but xenever doesn't check it.
     *
     * @param term - the model before the child
     * @param child - its name
     * @returns the ids of the wildcards, in model order
     */
    public matchingWildcards(term: Term, child: ModelChild): readonly string[] {
        const next = nextSymbols(term);
        return this.#wildcardsFor(child)
            .filter(({ id }) => next.has(id))
            .map(({ id }) => id);
    }

    /**
     * The wildcards that allow a child, wherever they are.
     *
     * @param child - its name
     * @param child.namespace - namespace of the name
     * @returns their symbols, in model order
     */
    #wildcardsFor({ namespace }: ModelChild): readonly ModelSymbol[] {
        return this.#wildcards.filter(({ allows }) => allows!(namespace));
    }
}
