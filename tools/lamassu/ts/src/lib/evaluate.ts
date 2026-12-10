import type { Arg, CompiledCode, Node } from '#internal/lib/analyze.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import { LamassuCodeRuleError } from '#internal/lib/errors.js';

/**
 * A condition whose value depends on facts not available yet: the tiers of those facts.
 */
export interface Unknown {
    readonly deps: ReadonlySet<number>;
}

/**
 * A condition's value given the facts available so far: true, false, or unknown until more facts load.
 */
export type Partial = boolean | Unknown;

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
    readonly now: number;
    readonly subject: number | string | null;
    /**
     * A fact's value by tier, or `undefined` while it isn't available (its tier hasn't come, or it has no source).
     */
    readonly fact: (tier: number) => LoadedFact | undefined;
    /**
     * The row's columns as handed in, for code rules.
     */
    readonly rawRow: Readonly<Record<string, unknown>>;
    /**
     * Called each time a code rule runs, so the gate can audit it.
     */
    readonly onCode: (code: CompiledCode) => void;
}

type Read = Unknown | { readonly value: RuntimeValue };

const unknownOf = (deps: Iterable<number>): Unknown => ({ deps: new Set(deps) });

const isUnknown = (value: Read): value is Unknown => 'deps' in value;

const readFact = (arg: Arg & { readonly from: 'fact' }, env: Env): Read => {
    const fact = env.fact(arg.tier);
    if (fact === undefined) {
        return unknownOf([arg.tier]);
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
 * Reads two operands, or the facts they still wait on.
 *
 * @param left - left operand
 * @param right - right operand
 * @param env - what the row can read
 * @returns both values, or every tier either still waits on
 */
const readPair = (
    left: Arg,
    right: Arg,
    env: Env
): Unknown | readonly [RuntimeValue, RuntimeValue] => {
    const a = read(left, env);
    const b = read(right, env);
    if (isUnknown(a)) {
        return isUnknown(b) ? unknownOf([...a.deps, ...b.deps]) : a;
    }
    return isUnknown(b) ? b : [a.value, b.value];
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

// eslint-disable-next-line sonarjs/function-return-type -- three-valued: a boolean, or the tiers it still waits on
const runCode = (code: CompiledCode, env: Env): Partial => {
    const facts: Record<string, unknown> = {};
    const waiting: number[] = [];
    for (const { name, tier } of code.facts) {
        const fact = env.fact(tier);
        if (fact === undefined) {
            waiting.push(tier);
        } else {
            facts[name] = fact.raw;
        }
    }
    if (waiting.length > 0) {
        return unknownOf(waiting);
    }
    const row = Object.fromEntries(code.columns.map(column => [column, env.rawRow[column]]));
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
 * Combines the parts of an `and` or an `or`: a part of the deciding value (true for an `or`, false for an `and`)
 * decides it at once, and otherwise it waits on every part still unknown.
 *
 * @param parts - compiled parts
 * @param isOr - whether the parts are an `or`'s
 * @param env - what the row can read
 * @returns the combined value
 */
const junction = (parts: readonly Node[], isOr: boolean, env: Env): Partial => {
    const deps: number[] = [];
    for (const part of parts) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- evaluate and junction recurse into each other
        const value = evaluate(part, env);
        if (value === isOr) {
            return isOr;
        }
        if (typeof value !== 'boolean') {
            deps.push(...value.deps);
        }
    }
    return deps.length === 0 ? !isOr : unknownOf(deps);
};

const isIn = (element: RuntimeValue, set: RuntimeValue): boolean =>
    element !== null && set !== null && (set as ReadonlySet<unknown>).has(element);

const isIntersecting = (a: RuntimeValue, b: RuntimeValue): boolean =>
    a !== null &&
    b !== null &&
    (a as ReadonlySet<unknown>).values().some(item => (b as ReadonlySet<unknown>).has(item));

/**
 * Evaluates a condition with the facts available so far (SPEC.md, "Partial evaluation"). Values follow two-valued
 * logic: a comparison involving null is false, and `isNull` is the only test for null. A fact that isn't available
 * makes its comparison unknown, and `and`, `or` and `not` combine unknowns as Kleene's three-valued logic does, so a
 * condition is decided as soon as the facts read so far decide it.
 *
 * @param node - compiled condition
 * @param env - what the row can read
 * @returns true, false, or the tiers it still waits on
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
        return isUnknown(value) ? value : value.value === null;
    }
    if (node.op === 'visible') {
        const fact = env.fact(node.tier);
        return fact === undefined ? unknownOf([node.tier]) : (fact.value as boolean);
    }
    if (node.op === 'code') {
        return runCode(node.code, env);
    }
    if (node.op === 'cmp') {
        const pair = readPair(node.left, node.right, env);
        if ('deps' in pair) {
            return pair;
        }
        const [a, b] = pair;
        return a !== null && b !== null && comparisons[node.cmp](a as number, b as number);
    }
    if (node.op === 'in') {
        const pair = readPair(node.element, node.set, env);
        return 'deps' in pair ? pair : isIn(...pair);
    }
    if (node.op === 'intersects') {
        const pair = readPair(node.left, node.right, env);
        return 'deps' in pair ? pair : isIntersecting(...pair);
    }
    return junction(node.parts, node.op === 'or', env);
};
