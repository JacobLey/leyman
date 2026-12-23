import type { Arg, CompiledCode, Node } from '#internal/lib/analyze.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import { LamassuCodeRuleError } from '#internal/lib/errors.js';

/**
 * Why a condition is unknown for good (SPEC.md, "Values"):
 *
 * - `null`: a comparison read a null operand;
 * - `missing-source`: it read a fact the gate has no source for;
 * - `outside-scope`: it delegates to a view outside the principal's scope.
 */
export type Cause = 'missing-source' | 'null' | 'outside-scope';

/**
 * A condition waiting on facts not loaded yet: the tiers of those facts.
 */
export interface Waiting {
    readonly deps: ReadonlySet<number>;
}

/**
 * A condition whose value is unknown for good, with why, and the tiers of the facts without a source it read.
 */
export interface Unknown {
    readonly causes: ReadonlySet<Cause>;
    readonly missing: ReadonlySet<number>;
}

/**
 * A condition's value given the facts available so far: true, false, unknown for good, or waiting on facts.
 */
export type Partial = boolean | Unknown | Waiting;

/**
 * A fact that has loaded: the value rules compare, and the value as the loader returned it, for code rules.
 */
export interface LoadedFact {
    readonly value: RuntimeValue;
    readonly raw: unknown;
}

/**
 * What a condition can read for one row.
 */
export interface Env {
    readonly row: Readonly<Record<string, RuntimeValue>>;
    /**
     * For the rules of an update that see the change: the row's columns after the update.
     */
    readonly after?: Readonly<Record<string, RuntimeValue>>;
    readonly now: number;
    readonly subject: number | string | null;
    /**
     * A tier's value: the fact as loaded (a delegation's is a boolean), unknown for good (no source, or a delegation
     * outside scope or decided on unknowns), or `undefined` while its tier hasn't come.
     */
    readonly fact: (tier: number) => LoadedFact | Unknown | undefined;
    /**
     * The columns of the row as handed in (the gate's snapshot of them), for code rules.
     */
    readonly rawRow: Readonly<Record<string, unknown>>;
    /**
     * Called each time a code rule runs, so the gate can audit it.
     */
    readonly onCode: (code: CompiledCode) => void;
}

type Read = Unknown | Waiting | { readonly value: RuntimeValue };

const waitingOn = (deps: Iterable<number>): Waiting => ({ deps: new Set(deps) });

/**
 * An unknown value.
 *
 * @param causes - why it's unknown
 * @param missing - tiers of the facts without a source it read
 * @returns the unknown value
 */
export const unknownOf = (causes: Iterable<Cause>, missing: Iterable<number> = []): Unknown => ({
    causes: new Set(causes),
    missing: new Set(missing),
});

/**
 * Whether a value is waiting on facts.
 *
 * @param value - a condition's value, or an operand's
 * @returns whether it waits
 */
export const isWaiting = (value: Partial | Read): value is Waiting =>
    typeof value === 'object' && 'deps' in value;

/**
 * Whether a value is unknown for good.
 *
 * @param value - a condition's value, or an operand's
 * @returns whether it is unknown
 */
export const isUnknown = (value: Partial | Read): value is Unknown =>
    typeof value === 'object' && 'causes' in value;

/**
 * Combines unknown values: every cause and every missing tier.
 *
 * @param values - the unknown parts of a condition
 * @returns the condition's unknown value
 */
const mergeUnknown = (values: readonly Unknown[]): Unknown =>
    unknownOf(
        values.flatMap(value => [...value.causes]),
        values.flatMap(value => [...value.missing])
    );

const readFact = (arg: Arg & { readonly from: 'fact' }, env: Env): Read => {
    const fact = env.fact(arg.tier);
    if (fact === undefined) {
        return waitingOn([arg.tier]);
    }
    if (isUnknown(fact)) {
        return fact;
    }
    if (arg.field === null || fact.value === null) {
        // A null record has every field null
        return { value: fact.value };
    }
    return {
        value: (fact.value as Readonly<Record<string, RuntimeValue>>)[arg.field] as RuntimeValue,
    };
};

const read = (arg: Arg, env: Env): Read => {
    if (arg.from === 'column') {
        return { value: env.row[arg.column] as RuntimeValue };
    }
    if (arg.from === 'after') {
        // Only the rules of an update read `after`, and the gate gives their rows the update's values
        return { value: env.after![arg.column] as RuntimeValue };
    }
    if (arg.from === 'literal') {
        return { value: arg.value };
    }
    if (arg.from === 'now') {
        return { value: env.now };
    }
    if (arg.from === 'subject') {
        return { value: env.subject };
    }
    return readFact(arg, env);
};

/**
 * Reads two operands. A null operand makes the comparison unknown whatever the other is, so it decides before anything
 * the other waits on (which can only add `null` again). An operand unknown for good waits for the other, so the
 * causes are always those of both.
 *
 * @param left - left operand
 * @param right - right operand
 * @param env - what the row can read
 * @returns both values, the comparison's unknown value, or every tier either still waits on
 */
const readPair = (
    left: Arg,
    right: Arg,
    env: Env
): Unknown | Waiting | readonly [RuntimeValue, RuntimeValue] => {
    const pair = [read(left, env), read(right, env)] as const;
    const isNullSide = pair.some(value => 'value' in value && value.value === null);
    const unknowns = pair.filter(value => isUnknown(value));
    const waiting = pair.filter(value => isWaiting(value));
    if (isNullSide || (unknowns.length > 0 && waiting.length === 0)) {
        return mergeUnknown([...unknowns, ...(isNullSide ? [unknownOf(['null'])] : [])]);
    }
    if (waiting.length > 0) {
        return waitingOn(waiting.flatMap(value => [...value.deps]));
    }
    const [a, b] = pair as readonly [{ value: RuntimeValue }, { value: RuntimeValue }];
    return [a.value, b.value];
};

// Only integers and timestamps are ordered, so every comparison is of numbers or of equal scalars
const comparisons: Readonly<
    Record<'eq' | 'ge' | 'gt' | 'le' | 'lt' | 'ne', (a: number, b: number) => boolean>
> = {
    eq: (a, b) => a === b,
    ne: (a, b) => a !== b,
    lt: (a, b) => a < b,
    le: (a, b) => a <= b,
    gt: (a, b) => a > b,
    ge: (a, b) => a >= b,
};

/**
 * A column's or fact's value as a code rule is given it, which is as its types say: a `Date` as its milliseconds and a
 * `bigint` as its number, so a rule decides alike on every encoding of a value. Nothing in it can be changed, since the
 * gate decides on the same value again, and may return it.
 *
 * @param value - the checked value, as handed in: a scalar, an array of them, or a record of those
 * @returns the value, frozen
 */
const codeValueOf = (value: unknown): unknown => {
    if (typeof value === 'bigint') {
        return Number(value);
    }
    if (typeof value !== 'object' || value === null) {
        return value;
    }
    if (value instanceof Date) {
        return value.getTime();
    }
    return Object.freeze(
        Array.isArray(value)
            ? value.map(item => codeValueOf(item))
            : Object.fromEntries(
                  Object.entries(value).map(([field, nested]) => [field, codeValueOf(nested)])
              )
    );
};

// eslint-disable-next-line sonarjs/function-return-type -- three-valued: a boolean, unknown, or the tiers it waits on
const runCode = (code: CompiledCode, env: Env): Partial => {
    const facts: Record<string, unknown> = {};
    const waiting: number[] = [];
    const unknowns: Unknown[] = [];
    for (const { name, tier } of code.facts) {
        const fact = env.fact(tier);
        if (fact === undefined) {
            waiting.push(tier);
        } else if (isUnknown(fact)) {
            unknowns.push(fact);
        } else {
            facts[name] = codeValueOf(fact.raw);
        }
    }
    // A fact without a source can never be given to the implementation, so the rule is unknown at once
    if (unknowns.length > 0) {
        return mergeUnknown(unknowns);
    }
    if (waiting.length > 0) {
        return waitingOn(waiting);
    }
    const row = Object.fromEntries(
        code.columns.map(column => [column, codeValueOf(env.rawRow[column])])
    );
    env.onCode(code);
    const result: unknown = code.implementation(row, facts, { now: env.now, subject: env.subject });
    if (typeof result !== 'boolean') {
        throw new LamassuCodeRuleError(
            code.resource,
            code.name,
            `returned ${typeof result}, not a boolean (code rules are synchronous)`
        );
    }
    return result;
};

/**
 * Combines the parts of an `and` or an `or` as Kleene's logic does: a part of the deciding value (true for an `or`,
 * false for an `and`) decides it at once; otherwise it waits on every part still waiting, then is unknown if any part
 * is, and else the other value.
 *
 * @param parts - compiled parts
 * @param isOr - whether the parts are an `or`'s
 * @param env - what the row can read
 * @returns the combined value
 */
const junction = (parts: readonly Node[], isOr: boolean, env: Env): Partial => {
    const deps: number[] = [];
    const unknowns: Unknown[] = [];
    for (const part of parts) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- evaluate and junction recurse into each other
        const value = evaluate(part, env);
        if (value === isOr) {
            return isOr;
        }
        if (isWaiting(value)) {
            deps.push(...value.deps);
        } else if (isUnknown(value)) {
            unknowns.push(value);
        }
    }
    if (deps.length > 0) {
        return waitingOn(deps);
    }
    return unknowns.length > 0 ? mergeUnknown(unknowns) : !isOr;
};

const isIn = (element: RuntimeValue, set: RuntimeValue): boolean =>
    (set as ReadonlySet<unknown>).has(element);

const isIntersecting = (a: RuntimeValue, b: RuntimeValue): boolean =>
    (a as ReadonlySet<unknown>).values().some(item => (b as ReadonlySet<unknown>).has(item));

/**
 * Evaluates a condition with the facts available so far (SPEC.md, "Values" and "Partial evaluation"). Values follow
 * SQL's three-valued logic: a comparison with a null operand is unknown, `isNull` is the only test for null, and
 * `and`, `or` and `not` follow Kleene's logic, so `not unknown` is unknown. A fact not loaded yet makes what reads it
 * wait on its tier, so a condition is decided as soon as the facts read so far decide it.
 *
 * @param node - compiled condition
 * @param env - what the row can read
 * @returns true, false, unknown with its causes, or the tiers it still waits on
 */
export const evaluate = (node: Node, env: Env): Partial => {
    if (node.op === 'const') {
        return node.value;
    }
    if (node.op === 'not') {
        const value = evaluate(node.part, env);
        return typeof value === 'boolean' ? !value : value;
    }
    if (node.op === 'isNull') {
        const value = read(node.arg, env);
        return 'value' in value ? value.value === null : value;
    }
    if (node.op === 'visible') {
        const fact = env.fact(node.tier);
        if (fact === undefined) {
            return waitingOn([node.tier]);
        }
        return isUnknown(fact) ? fact : (fact.value as boolean);
    }
    if (node.op === 'code') {
        return runCode(node.code, env);
    }
    if (node.op === 'cmp') {
        const pair = readPair(node.left, node.right, env);
        if (!Array.isArray(pair)) {
            return pair as Unknown | Waiting;
        }
        const [a, b] = pair as readonly [RuntimeValue, RuntimeValue];
        return comparisons[node.cmp](a as number, b as number);
    }
    if (node.op === 'in' || node.op === 'intersects') {
        const [left, right] = node.op === 'in' ? [node.element, node.set] : [node.left, node.right];
        const pair = readPair(left, right, env);
        if (!Array.isArray(pair)) {
            return pair as Unknown | Waiting;
        }
        const [a, b] = pair as readonly [RuntimeValue, RuntimeValue];
        return node.op === 'in' ? isIn(a, b) : isIntersecting(a, b);
    }
    return junction(node.parts, node.op === 'or', env);
};
