import type { CompiledPolicy, RowFactInfo } from '#internal/lib/analyze.js';
import type { Condition, Operand } from '#internal/lib/document.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import { byCodeUnit } from '#internal/lib/document.js';

/**
 * A value a scope filter reads (SPEC.md, "Scope"): a column of the row, a field of a related record or the element of
 * a related set (only inside `related` and `unrelated`), or a value bound for the request. A value is never null, and a
 * set value is never empty: the derivation folds both away.
 */
export type ScopeTerm =
    | { readonly column: string }
    | { readonly element: true }
    | { readonly field: string }
    | { readonly value: boolean | number | string | readonly number[] | readonly string[] };

/**
 * A comparison of two terms in a scope filter, with the meaning it has in a rule.
 */
export type ScopeComparison =
    | { readonly eq: readonly [ScopeTerm, ScopeTerm] }
    | { readonly ge: readonly [ScopeTerm, ScopeTerm] }
    | { readonly gt: readonly [ScopeTerm, ScopeTerm] }
    | { readonly le: readonly [ScopeTerm, ScopeTerm] }
    | { readonly lt: readonly [ScopeTerm, ScopeTerm] }
    | { readonly ne: readonly [ScopeTerm, ScopeTerm] };

/**
 * A test negation can't be pushed into, so a `not` stays above it.
 */
export type ScopeTest =
    | { readonly in: readonly [ScopeTerm, ScopeTerm] }
    | { readonly intersects: readonly [ScopeTerm, ScopeTerm] }
    | { readonly isNull: ScopeTerm };

/**
 * A row filter derived from a policy (SPEC.md, "Scope"), in negation normal form, with three-valued (Kleene) meaning:
 * a row is in scope when the filter is true. `related` holds when some row of a fact's relation matches the row and
 * satisfies `where`; `unrelated` when none does; `visible` when the row the `via` columns point to passes `where`.
 */
export type ScopeFilter =
    | ScopeComparison
    | ScopeTest
    | { readonly and: readonly ScopeFilter[] }
    | { readonly const: boolean }
    | { readonly not: ScopeTest }
    | { readonly or: readonly ScopeFilter[] }
    | { readonly related: { readonly fact: string; readonly where: ScopeFilter } }
    | { readonly unrelated: { readonly fact: string; readonly where: ScopeFilter } }
    | {
          readonly visible: {
              readonly view: string;
              readonly via: readonly string[];
              readonly where: ScopeFilter;
          };
      };

/**
 * Why part of a rule has no exact scope, so its filter is widened to true there:
 *
 * - `opaque-fact`: it reads a row fact that declares no relation;
 * - `two-row-facts`: one comparison reads two row facts;
 * - `code`: it runs a code rule;
 * - `negated-visible`: a delegation under a `not` (or in a deny rule), since a row that isn't visible may be unknown
 *   rather than false.
 */
export type WidenReason = 'code' | 'negated-visible' | 'opaque-fact' | 'two-row-facts';

/**
 * A place in the policy document where a scope is widened.
 */
export interface Widened {
    /**
     * JSON pointer of the condition widened, in the policy document.
     */
    readonly path: string;
    readonly reason: WidenReason;
}

/**
 * The scope of a request for some views of a resource: a superset of the rows the gate allows, as a filter a
 * translator turns into a query. It is `or(branches) and filter`: one branch per rule in play of the first view, so a
 * translator can query each branch on its own. With no branches, no row is in scope.
 */
export interface Scope {
    readonly resource: string;
    readonly views: readonly string[];
    /**
     * The principal's subject, which a `keyAndSubject` relation is matched on, or `null` for none.
     */
    readonly subject: number | string | null;
    /**
     * Whether the filter is exactly the rows the gate allows, given each relational loader keeps its relation: true
     * when nothing was widened.
     */
    readonly exact: boolean;
    readonly widened: readonly Widened[];
    readonly branches: readonly ScopeFilter[];
    readonly filter: ScopeFilter;
}

/**
 * Whose rules are in play: allow rules (users and delegated principals), boundary rules (a service about a subject), or
 * none (an unbounded service, allowed unless denied).
 */
export type ScopePlay = 'allow' | 'boundary' | 'unbounded';

/**
 * What a derivation knows about the request.
 */
export interface ScopeContext {
    readonly policy: CompiledPolicy;
    readonly play: ScopePlay;
    /**
     * The principal's scope, or `null` for every view.
     */
    readonly scope: ReadonlySet<string> | null;
    readonly subject: number | string | null;
    readonly now: number;
    /**
     * A viewer fact's loaded value, or `undefined` when the gate has no source for it. Every viewer fact
     * `scopeViewerFacts` names that has a source is loaded.
     */
    readonly viewerFact: (name: string) => { readonly value: RuntimeValue } | undefined;
    readonly hasViewerFact: (name: string) => boolean;
    readonly hasRowFact: (resource: string, fact: string) => boolean;
    readonly hasLoad: (resource: string) => boolean;
}

interface Part {
    readonly filter: ScopeFilter;
    readonly widened: readonly Widened[];
}

const TRUE: ScopeFilter = { const: true };
const FALSE: ScopeFilter = { const: false };
const exactly = (filter: ScopeFilter): Part => ({ filter, widened: [] });
const isTrue = (filter: ScopeFilter): boolean => 'const' in filter && filter.const;
const isFalse = (filter: ScopeFilter): boolean => 'const' in filter && !filter.const;

/**
 * Combines parts with `and`: false if any part is false, else the parts that aren't true. Widened parts stay counted,
 * unless a false part makes the whole false exactly.
 *
 * @param parts - filters, each with what was widened in it
 * @returns their conjunction
 */
const allOf = (parts: readonly Part[]): Part => {
    if (parts.some(part => isFalse(part.filter))) {
        return exactly(FALSE);
    }
    const rest = parts.filter(part => !isTrue(part.filter)).map(part => part.filter);
    const widened = parts.flatMap(part => part.widened);
    if (rest.length === 0) {
        return { filter: TRUE, widened };
    }
    return { filter: rest.length === 1 ? rest[0]! : { and: rest }, widened };
};

/**
 * Combines parts with `or`: true if any part is exactly true, else the parts that aren't false.
 *
 * @param parts - filters, each with what was widened in it
 * @returns their disjunction
 */
const anyOf = (parts: readonly Part[]): Part => {
    const live = parts.filter(part => !isFalse(part.filter));
    if (live.some(part => isTrue(part.filter) && part.widened.length === 0)) {
        return exactly(TRUE);
    }
    const widened = live.flatMap(part => part.widened);
    if (live.some(part => isTrue(part.filter))) {
        return { filter: TRUE, widened };
    }
    if (live.length === 0) {
        return exactly(FALSE);
    }
    return {
        filter: live.length === 1 ? live[0]!.filter : { or: live.map(part => part.filter) },
        widened,
    };
};

const widen = (path: string, reason: WidenReason): Part => ({
    filter: TRUE,
    widened: [{ path, reason }],
});

/**
 * An operand as the derivation sees it: a value known for the request, a term the filter reads per row, a row fact
 * the row's key selects, or unknown for good (its fact has no source).
 */
type Classified =
    | { readonly kind: 'fixed'; readonly value: RuntimeValue }
    | { readonly kind: 'row'; readonly fact: string; readonly field: string | null }
    | { readonly kind: 'term'; readonly term: ScopeTerm }
    | { readonly kind: 'unknown' };

const flip: Readonly<Record<string, string>> = {
    eq: 'ne',
    ne: 'eq',
    lt: 'ge',
    ge: 'lt',
    gt: 'le',
    le: 'gt',
};

type Scalar = boolean | number | string;

const comparisons: Readonly<Record<string, (a: Scalar, b: Scalar) => boolean>> = {
    eq: (a, b) => a === b,
    ne: (a, b) => a !== b,
    lt: (a, b) => a < b,
    le: (a, b) => a <= b,
    gt: (a, b) => a > b,
    ge: (a, b) => a >= b,
};

/**
 * The absent value of a relational fact: what it is for a key matching no row.
 *
 * @param info - the fact
 * @returns an empty set, a null record or false
 */
const absentValue = (info: RowFactInfo): RuntimeValue => {
    if (info.type.kind === 'set') {
        return new Set();
    }
    return info.type.kind === 'record' ? null : false;
};

/**
 * A bound value as the scope writes it: sets as arrays, distinct and sorted (numbers by value, strings by code unit),
 * so the scope is the same in every language.
 *
 * @param value - a value that isn't null
 * @returns a `value` term
 */
const valueTerm = (value: RuntimeValue): ScopeTerm => {
    if (value instanceof Set) {
        const items = [...(value as ReadonlySet<number | string>)];
        return {
            value:
                typeof items[0] === 'number'
                    ? (items as number[]).toSorted((a, b) => a - b)
                    : (items as string[]).toSorted(byCodeUnit),
        };
    }
    return { value: value as boolean | number | string };
};

const isEmptySet = (value: RuntimeValue): boolean =>
    value instanceof Set && (value as ReadonlySet<unknown>).size === 0;

/**
 * Evaluates a comparison of known values with Kleene's logic: unknown (`null`) when an operand is null.
 *
 * @param op - comparison
 * @param a - left value
 * @param b - right value
 * @returns true, false or null for unknown
 */
const compareKnown = (op: string, a: RuntimeValue, b: RuntimeValue): boolean | null => {
    if (a === null || b === null) {
        return null;
    }
    if (op === 'in') {
        return (b as ReadonlySet<unknown>).has(a);
    }
    if (op === 'intersects') {
        return (a as ReadonlySet<unknown>)
            .values()
            .some(item => (b as ReadonlySet<unknown>).has(item));
    }
    return comparisons[op]!(a as number, b as number);
};

/**
 * The operands of a comparison or `isNull`.
 *
 * @param condition - a condition that is neither a junction, `not`, `const`, `visible` nor `code`
 * @returns its operands, left to right
 */
const operandsOf = (condition: Condition): readonly Operand[] =>
    'isNull' in condition
        ? [condition.isNull]
        : (Object.values(condition)[0] as readonly Operand[]);

/**
 * What a condition reads per row: whether it reads columns, whether it runs a delegation or code rule, and the row
 * facts it reads.
 */
interface Reads {
    hasColumns: boolean;
    isOpaque: boolean;
    readonly rowFacts: Set<string>;
}

const emptyReads = (): Reads => ({ hasColumns: false, isOpaque: false, rowFacts: new Set() });

const viewIdParts = (id: string): readonly [string, string] => id.split('.') as [string, string];

/**
 * A comparison with no row fact left: of known values (folded), or of terms.
 *
 * @param op - `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `in`, `intersects` or `isNull`
 * @param left - left operand
 * @param right - right operand, `null` for `isNull`
 * @param isNegated - whether it is under an odd number of `not`s
 * @returns its filter
 */
const comparison = (
    op: string,
    left: Classified & { kind: 'fixed' | 'term' },
    right: (Classified & { kind: 'fixed' | 'term' }) | null,
    isNegated: boolean
): ScopeFilter => {
    if (right === null) {
        if (left.kind === 'fixed') {
            return { const: (left.value === null) !== isNegated };
        }
        return isNegated ? { not: { isNull: left.term } } : { isNull: left.term };
    }
    if (left.kind === 'fixed' && right.kind === 'fixed') {
        const value = compareKnown(op, left.value, right.value);
        // Unknown is never true, negated or not
        return { const: value !== null && value !== isNegated };
    }
    const operands = [left, right];
    // A null value makes the comparison unknown for every row
    if (operands.some(operand => operand.kind === 'fixed' && operand.value === null)) {
        return FALSE;
    }
    const terms = operands.map(operand =>
        operand.kind === 'term' ? operand.term : valueTerm(operand.value)
    ) as [ScopeTerm, ScopeTerm];
    // Only `in` and `intersects` read sets
    if (operands.some(operand => operand.kind === 'fixed' && isEmptySet(operand.value))) {
        // Nothing is in an empty set: false, or (negated) true wherever the other side isn't null. Folded here,
        // since SQL's `x = ANY('{}')` is false even for a null x, where the rule is unknown
        const nonNull = terms
            .filter(term => !('value' in term))
            .map((term): ScopeFilter => ({ not: { isNull: term } }));
        return isNegated ? allOf(nonNull.map(filter => exactly(filter))).filter : FALSE;
    }
    if (op === 'in' || op === 'intersects') {
        const test = { [op]: terms } as unknown as ScopeTest;
        if (!isNegated) {
            return test;
        }
        // SQL's `x = ANY(s)` is false for an empty set even when x is null, where the rule is unknown: a set held
        // in a column may be empty, so a null element is ruled out first
        return op === 'in' && left.kind === 'term' && right.kind === 'term'
            ? { and: [{ not: { isNull: left.term } }, { not: test }] }
            : { not: test };
    }
    return { [isNegated ? flip[op]! : op]: terms } as unknown as ScopeComparison;
};

/**
 * A comparison reading one relational set fact: whether some row of its relation holds the other side.
 *
 * @param op - `in` or `intersects` (a set is only ever compared by these)
 * @param fact - the name of the set fact
 * @param other - the other side
 * @param isNegated - whether it is negated
 * @returns its filter
 */
const setLeaf = (
    op: string,
    fact: string,
    other: Classified & { kind: 'fixed' | 'term' },
    isNegated: boolean
): ScopeFilter => {
    if (other.kind === 'fixed' && (other.value === null || isEmptySet(other.value))) {
        // Unknown, or nothing intersects an empty set (the set fact itself is never null)
        return { const: other.value !== null && isNegated };
    }
    const term = other.kind === 'term' ? other.term : valueTerm(other.value);
    const where: ScopeFilter =
        op === 'in' ? { eq: [{ element: true }, term] } : { in: [{ element: true }, term] };
    if (!isNegated) {
        return { related: { fact, where } };
    }
    // Negated, it holds when no row matches, and the other side isn't null (else unknown). Never `NOT IN` a
    // subquery, which a null in the relation makes unknown for every row
    const unrelated: ScopeFilter = { unrelated: { fact, where } };
    return other.kind === 'term' ? { and: [{ not: { isNull: term } }, unrelated] } : unrelated;
};

/**
 * Derives the scopes of one gate's requests.
 */
export interface ScopeDeriver {
    readonly scope: (resource: string, views: readonly string[]) => Scope;
}

/**
 * Derives scopes for one request (SPEC.md, "Scope").
 *
 * @param context - the request
 * @returns a deriver of the request's scope
 */
export const createScopeDeriver = (context: ScopeContext): ScopeDeriver => {
    /**
     * How a record or boolean fact is read inside a group: as the related row (`present`), or as no row (`absent`).
     */
    type Reading = 'absent' | 'present';

    const { policy } = context;

    const isInScope = (viewId: string): boolean =>
        context.scope === null || context.scope.has(viewId);

    /**
     * Whether a relational fact's relation can match no row for this request: one matched on the subject, when there
     * is none.
     *
     * @param info - the fact
     * @returns whether every row has its absent value
     */
    const isUnmatchable = (info: RowFactInfo): boolean =>
        info.relation === 'keyAndSubject' && context.subject === null;

    const classify = (
        resource: string,
        read: Operand,
        readings: ReadonlyMap<string, Reading>
    ): Classified => {
        // A view's rules never read `after`, which only an update's rules may (the analyzer refuses it elsewhere)
        const operand = read as Exclude<Operand, { readonly after: string }>;
        if ('column' in operand) {
            return { kind: 'term', term: { column: operand.column } };
        }
        if ('literal' in operand) {
            const { literal } = operand;
            return {
                kind: 'fixed',
                value: Array.isArray(literal)
                    ? new Set(literal as readonly (number | string)[])
                    : (literal as boolean | number | string),
            };
        }
        if ('context' in operand) {
            return {
                kind: 'fixed',
                value: operand.context === 'now' ? context.now : context.subject,
            };
        }
        const field = operand.field ?? null;
        const pick = (value: RuntimeValue): Classified => ({
            kind: 'fixed',
            value:
                field === null || value === null
                    ? value
                    : (value as Readonly<Record<string, RuntimeValue>>)[field]!,
        });
        if (policy.viewerFacts.has(operand.fact)) {
            const loaded = context.viewerFact(operand.fact);
            return loaded === undefined ? { kind: 'unknown' } : pick(loaded.value);
        }
        const info = policy.resources.get(resource)!.rowFacts.get(operand.fact)!;
        if (!context.hasRowFact(resource, operand.fact)) {
            return { kind: 'unknown' };
        }
        const reading = readings.get(operand.fact);
        if (reading === 'absent' || isUnmatchable(info)) {
            return pick(absentValue(info));
        }
        if (reading === 'present') {
            if (info.type.kind === 'scalar') {
                return { kind: 'fixed', value: true };
            }
            // A present record isn't null; its fields are the related row's
            return field === null
                ? { kind: 'fixed', value: {} }
                : { kind: 'term', term: { field } };
        }
        return { kind: 'row', fact: operand.fact, field };
    };

    /**
     * What a condition reads per row: columns, row facts, and delegations or code rules. Viewer facts, literals, `now`
     * and the subject are known for the request.
     *
     * @param condition - a rule's condition, or part of one
     * @param out - what it reads so far, added to
     * @returns `out`
     */
    const reads = (condition: Condition, out: Reads = emptyReads()): Reads => {
        if ('and' in condition || 'or' in condition) {
            const parts = 'and' in condition ? condition.and : condition.or;
            for (const part of parts) {
                reads(part, out);
            }
        } else if ('not' in condition) {
            reads(condition.not, out);
        } else if ('visible' in condition || 'code' in condition) {
            out.isOpaque = true;
        } else if (!('const' in condition)) {
            const operands = operandsOf(condition);
            for (const operand of operands) {
                if ('column' in operand) {
                    out.hasColumns = true;
                } else if ('fact' in operand && !policy.viewerFacts.has(operand.fact)) {
                    out.rowFacts.add(operand.fact);
                }
            }
        }
        return out;
    };

    /**
     * The record or boolean fact a condition reads, when it is the only thing it reads per row besides columns, and it
     * is relational and has a source: such a condition is read through its relation as a group. A fact that can match no
     * row for the request isn't read per row: its value is known.
     *
     * @param resource - the condition's resource
     * @param condition - a rule's condition, or part of one
     * @param readings - facts already read as a group
     * @param isColumnAllowed - whether it may read columns too (a single comparison, correlated with the row)
     * @returns the fact's name, or `null`
     */
    const groupFact = (
        resource: string,
        condition: Condition,
        readings: ReadonlyMap<string, Reading>,
        isColumnAllowed: boolean
    ): string | null => {
        const found = reads(condition);
        const facts = policy.resources.get(resource)!.rowFacts;
        const [name, ...others] = [...found.rowFacts].filter(
            fact => !isUnmatchable(facts.get(fact)!)
        );
        if (
            name === undefined ||
            others.length > 0 ||
            found.isOpaque ||
            (!isColumnAllowed && found.hasColumns)
        ) {
            return null;
        }
        const info = facts.get(name)!;
        return info.relation !== null &&
            info.type.kind !== 'set' &&
            !readings.has(name) &&
            context.hasRowFact(resource, name)
            ? name
            : null;
    };

    /**
     * Derives the filter of a condition, pushing negations to the leaves (Kleene: `not and` is `or not`, `not eq` is
     * `ne`, and so on).
     *
     * @param resource - the condition's resource
     * @param condition - a rule's condition, or part of one
     * @param isNegated - whether it is under an odd number of `not`s
     * @param path - its JSON pointer in the policy document
     * @param readings - record and boolean facts read as a group, and how
     * @returns its filter, and what was widened in it
     */
    const derive = (
        resource: string,
        condition: Condition,
        isNegated: boolean,
        path: string,
        readings: ReadonlyMap<string, Reading> = new Map()
    ): Part => {
        if ('not' in condition) {
            return derive(resource, condition.not, !isNegated, `${path}/not`, readings);
        }
        if ('const' in condition) {
            return exactly({ const: condition.const !== isNegated });
        }
        const isJunction = 'and' in condition || 'or' in condition;
        const group = groupFact(resource, condition, readings, !isJunction);
        if (group !== null) {
            // eslint-disable-next-line @typescript-eslint/no-use-before-define -- derive and grouped recurse into each other
            return grouped(resource, condition, isNegated, path, readings, group);
        }
        if ('and' in condition || 'or' in condition) {
            const op = 'and' in condition ? 'and' : 'or';
            const parts = ('and' in condition ? condition.and : condition.or).map((part, index) =>
                derive(resource, part, isNegated, `${path}/${op}/${index}`, readings)
            );
            return (op === 'and') === isNegated ? anyOf(parts) : allOf(parts);
        }
        if ('code' in condition) {
            const code = policy.resources.get(resource)!.code.get(condition.code)!;
            const isMissing = code.facts.some(({ name }) =>
                policy.viewerFacts.has(name)
                    ? !context.hasViewerFact(name)
                    : !context.hasRowFact(resource, name)
            );
            // A code rule missing a declared fact is unknown, which is never true
            return isMissing ? exactly(FALSE) : widen(path, 'code');
        }
        if ('visible' in condition) {
            // eslint-disable-next-line @typescript-eslint/no-use-before-define -- derive and delegation recurse into each other
            return delegation(resource, condition.visible, isNegated, path);
        }
        const [op] = Object.keys(condition) as [string];
        const operands = operandsOf(condition);
        const classified = operands.map(operand => classify(resource, operand, readings));
        if (classified.some(operand => operand.kind === 'unknown')) {
            return exactly(FALSE);
        }
        const rowFacts = new Set(
            classified.filter(operand => operand.kind === 'row').map(operand => operand.fact)
        );
        if (rowFacts.size > 1) {
            return widen(path, 'two-row-facts');
        }
        if (rowFacts.size === 1) {
            const [fact] = rowFacts as unknown as [string];
            // A record or boolean relational fact with a source is read as a group, so a row fact left here is a set,
            // or declares no relation
            if (policy.resources.get(resource)!.rowFacts.get(fact)!.relation === null) {
                return widen(path, 'opaque-fact');
            }
            const other = classified.find(operand => operand.kind !== 'row') as
                | (Classified & { kind: 'fixed' | 'term' })
                | undefined;
            // Typing allows a set fact only as `in`'s set or one side of `intersects`; both sides one fact is two reads
            return other === undefined
                ? widen(path, 'two-row-facts')
                : exactly(setLeaf(op, fact, other, isNegated));
        }
        const [left, right] = classified as [
            Classified & { kind: 'fixed' | 'term' },
            (Classified & { kind: 'fixed' | 'term' }) | undefined,
        ];
        return exactly(comparison(op, left, right ?? null, isNegated));
    };

    /**
     * Derives a condition that reads one record or boolean relational fact, through its relation: some related row
     * satisfies it (the fact read as that row), or no row is related and it holds of the absent value. At most one
     * row is related, so this is exact.
     *
     * @param resource - the condition's resource
     * @param condition - a rule's condition, or part of one
     * @param isNegated - whether it is negated
     * @param path - its JSON pointer
     * @param readings - facts already read as a group
     * @param fact - the fact read as a group
     * @returns its filter
     */
    const grouped = (
        resource: string,
        condition: Condition,
        isNegated: boolean,
        path: string,
        readings: ReadonlyMap<string, Reading>,
        fact: string
    ): Part => {
        const present = derive(
            resource,
            condition,
            isNegated,
            path,
            new Map([...readings, [fact, 'present']])
        );
        const absent = derive(
            resource,
            condition,
            isNegated,
            path,
            new Map([...readings, [fact, 'absent']])
        );
        return anyOf([
            isFalse(present.filter)
                ? exactly(FALSE)
                : {
                      filter: { related: { fact, where: present.filter } },
                      widened: present.widened,
                  },
            allOf([exactly({ unrelated: { fact, where: TRUE } }), absent]),
        ]);
    };

    /**
     * The filter of a view: one of its rules in play holds, and none of its deny rules.
     *
     * @param viewId - `resource.view`
     * @returns its rules in play's filters, and its deny rules' filters, negated
     */
    const viewParts = (viewId: string): { readonly branches: Part[]; readonly denies: Part[] } => {
        if (!isInScope(viewId)) {
            return { branches: [], denies: [] };
        }
        const [resource, view] = viewIdParts(viewId);
        const doc = policy.document.resources[resource]!.views[view]!;
        const at = `/resources/${resource}/views/${view}`;
        const denies = doc.deny.map((rule, index) =>
            derive(resource, rule.condition, true, `${at}/deny/${index}/condition`)
        );
        if (context.play === 'unbounded') {
            return { branches: [exactly(TRUE)], denies };
        }
        const kind = context.play === 'allow' ? 'allow' : 'boundary';
        return {
            branches: doc[kind].map((rule, index) =>
                derive(resource, rule.condition, false, `${at}/${kind}/${index}/condition`)
            ),
            denies,
        };
    };

    const viewFilter = (viewId: string): Part => {
        const { branches, denies } = viewParts(viewId);
        return allOf([anyOf(branches), ...denies]);
    };

    /**
     * Derives `visible(view, via)`: the row `via` points to is allowed, so its key is among the target view's scope
     * (or, for a self-delegation, the row itself passes it). Negated, it widens: a row that isn't allowed may be
     * unknown rather than false.
     *
     * @param resource - the delegating resource
     * @param visible - the `visible` operator's operands
     * @param visible.view - the target view
     * @param visible.via - the columns holding the target's key
     * @param isNegated - whether it is negated
     * @param path - its JSON pointer
     * @returns its filter
     */
    const delegation = (
        resource: string,
        visible: { readonly view: string; readonly via: readonly string[] },
        isNegated: boolean,
        path: string
    ): Part => {
        const [target] = viewIdParts(visible.view);
        const targetKey = policy.resources.get(target)!.key;
        const isSelf =
            target === resource &&
            visible.via.every((column, index) => column === targetKey[index]);
        // Outside scope, or with no loader for the target, it is false where a via column is null (no such row) and
        // unknown elsewhere: never true, and negated true only where a via column is null
        if (!isInScope(visible.view) || (!isSelf && !context.hasLoad(target))) {
            return exactly(
                isNegated
                    ? anyOf(visible.via.map(column => exactly({ isNull: { column } }))).filter
                    : FALSE
            );
        }
        if (isNegated) {
            return widen(path, 'negated-visible');
        }
        const where = viewFilter(visible.view);
        if (isSelf || isFalse(where.filter)) {
            return where;
        }
        return {
            filter: { visible: { view: visible.view, via: visible.via, where: where.filter } },
            widened: where.widened,
        };
    };

    return {
        /**
         * Derives the scope of a request.
         *
         * @param resource - the resource's name
         * @param views - the required views, the first giving the branches
         * @returns the rows the request may see, as a filter
         */
        scope: (resource: string, views: readonly string[]): Scope => {
            const [first, ...rest] = views.map(view => `${resource}.${view}`);
            const { branches, denies } = viewParts(first!);
            const union = anyOf(branches);
            const filter = allOf([...denies, ...rest.map(viewId => viewFilter(viewId))]);
            const isNothing = isFalse(union.filter) || isFalse(filter.filter);
            const kept = isTrue(union.filter)
                ? [union]
                : branches.filter(branch => !isFalse(branch.filter));
            const widened = isNothing
                ? []
                : [...kept, filter]
                      .flatMap(part => part.widened)
                      .filter(
                          (item, index, all) =>
                              all.findIndex(other => other.path === item.path) === index
                      );
            return {
                resource,
                views,
                widened,
                subject: context.subject,
                exact: widened.length === 0,
                branches: isNothing ? [] : kept.map(part => part.filter),
                filter: isNothing ? FALSE : filter.filter,
            };
        },
    };
};

/**
 * The viewer facts a scope may read: those the rules in play read, in the requested views and in the views they
 * delegate to within the principal's scope, in the policy's order. The gate loads them before deriving.
 *
 * @param policy - the compiled policy
 * @param resource - the resource's name
 * @param views - the requested views
 * @param play - which rules decide for the principal
 * @param scope - the principal's scope, or `null` for every view
 * @returns viewer fact names, in the policy's order
 */
export const scopeViewerFacts = (
    policy: CompiledPolicy,
    resource: string,
    views: readonly string[],
    play: ScopePlay,
    scope: ReadonlySet<string> | null
): string[] => {
    const found = new Set<string>();
    const seen = new Set<string>();
    const walk = (condition: Condition): void => {
        if ('and' in condition || 'or' in condition) {
            const parts = 'and' in condition ? condition.and : condition.or;
            for (const part of parts) {
                walk(part);
            }
        } else if ('not' in condition) {
            walk(condition.not);
        } else if ('visible' in condition) {
            // eslint-disable-next-line @typescript-eslint/no-use-before-define -- views and conditions recurse
            visit(condition.visible.view);
        } else if (!('const' in condition) && !('code' in condition)) {
            const operands = operandsOf(condition);
            for (const operand of operands) {
                // Row facts are left out below
                if ('fact' in operand) {
                    found.add(operand.fact);
                }
            }
        }
    };
    const visit = (viewId: string): void => {
        if (seen.has(viewId) || (scope !== null && !scope.has(viewId))) {
            return;
        }
        seen.add(viewId);
        const [target, view] = viewIdParts(viewId);
        const doc = policy.document.resources[target]!.views[view]!;
        const plays = { allow: doc.allow, boundary: doc.boundary, unbounded: [] };
        for (const rule of [...doc.deny, ...plays[play]]) {
            walk(rule.condition);
        }
    };
    for (const view of views) {
        visit(`${resource}.${view}`);
    }
    return policy.document.facts.map(fact => fact.name).filter(name => found.has(name));
};

/**
 * What a rule widens, judged from the policy alone: each leaf that reads an opaque fact or two row facts, runs a code
 * rule, or delegates under a `not`. Delegations count as exact here; the target view's own scope says whether it is.
 *
 * @param policy - the compiled policy
 * @param resource - the rule's resource
 * @param condition - the rule's condition
 * @param isNegated - whether it is read negated (a deny rule)
 * @param path - the condition's JSON pointer
 * @returns the widened leaves, and the views delegated to where not negated
 */
export const staticWidening = (
    policy: CompiledPolicy,
    resource: string,
    condition: Condition,
    isNegated: boolean,
    path: string
): { readonly widened: Widened[]; readonly delegates: string[] } => {
    const widened: Widened[] = [];
    const delegates: string[] = [];
    const rowFacts = policy.resources.get(resource)!.rowFacts;
    const walk = (node: Condition, isNodeNegated: boolean, at: string): void => {
        if ('and' in node || 'or' in node) {
            const op = 'and' in node ? 'and' : 'or';
            const parts = ('and' in node ? node.and : node.or).entries();
            for (const [index, part] of parts) {
                walk(part, isNodeNegated, `${at}/${op}/${index}`);
            }
        } else if ('not' in node) {
            walk(node.not, !isNodeNegated, `${at}/not`);
        } else if ('code' in node) {
            widened.push({ path: at, reason: 'code' });
        } else if ('visible' in node) {
            if (isNodeNegated) {
                widened.push({ path: at, reason: 'negated-visible' });
            } else {
                delegates.push(node.visible.view);
            }
        } else if (!('const' in node)) {
            const operands = operandsOf(node);
            const reads = operands
                .filter(operand => 'fact' in operand && rowFacts.has(operand.fact))
                .map(operand => (operand as { readonly fact: string }).fact);
            const facts = new Set(reads);
            const [first] = facts;
            if (facts.size > 1) {
                widened.push({ path: at, reason: 'two-row-facts' });
            } else if (first !== undefined && rowFacts.get(first)!.relation === null) {
                widened.push({ path: at, reason: 'opaque-fact' });
            } else if (reads.length > 1 && rowFacts.get(first!)!.type.kind === 'set') {
                // A record or boolean fact on both sides is read through its relation as one row; a set fact isn't
                widened.push({ path: at, reason: 'two-row-facts' });
            }
        }
    };
    walk(condition, isNegated, path);
    return { widened, delegates };
};

/**
 * Whether a view's scope is exact for each kind of principal, judged from the policy alone: what its deny rules and
 * rules in play widen, and what the views they delegate to widen in turn.
 *
 * @param policy - the compiled policy
 * @param viewId - `resource.view`
 * @param play - whose rules are in play
 * @returns every widened leaf, in walk order
 */
export const staticViewWidening = (
    policy: CompiledPolicy,
    viewId: string,
    play: ScopePlay
): Widened[] => {
    const out: Widened[] = [];
    const seen = new Set<string>();
    const visit = (id: string): void => {
        if (seen.has(id)) {
            return;
        }
        seen.add(id);
        const [resource, view] = viewIdParts(id);
        const doc = policy.document.resources[resource]!.views[view]!;
        const at = `/resources/${resource}/views/${view}`;
        const rules: (readonly [Condition, boolean, string])[] = doc.deny.map(
            (rule, index) => [rule.condition, true, `${at}/deny/${index}/condition`] as const
        );
        // An unbounded service has no rules in play: only the deny rules
        if (play !== 'unbounded') {
            rules.push(
                ...doc[play].map(
                    (rule, index) =>
                        [rule.condition, false, `${at}/${play}/${index}/condition`] as const
                )
            );
        }
        for (const [condition, isNegated, path] of rules) {
            const { widened, delegates } = staticWidening(
                policy,
                resource,
                condition,
                isNegated,
                path
            );
            // Each view is walked once, so each leaf comes once
            out.push(...widened);
            for (const target of delegates) {
                visit(target);
            }
        }
    };
    visit(viewId);
    return out;
};
