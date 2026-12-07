import type { StackEntry } from '#to-error';
import { hasProperty, isObject, safeGet, safeStringify } from '#safe';
import { convertError, getErrorMessage } from '#to-error';

/**
 * How an error relates to the one above it in the tree.
 */
export type ErrorRelation = 'aggregate' | 'cause' | 'root';

/**
 * One error in the tree that `walkErrors` visits.
 */
export interface ErrorNode {
    /**
     * The value, converted with `toError`.
     */
    readonly error: Error;
    /**
     * Distance from the root, which is `0`.
     */
    readonly depth: number;
    /**
     * `root` for the value passed in, `cause` for an error's `cause`, `aggregate` for an entry in an
     * error's `errors` (as on `AggregateError`).
     */
    readonly relation: ErrorRelation;
    /**
     * `true` when `maxDepth` stopped the walk here, so this error's own cause and errors were skipped.
     */
    readonly truncated: boolean;
}

/**
 * Options for `walkErrors` and `formatError`.
 */
export interface WalkOptions {
    /**
     * Deepest level to visit. The root is level `0`.
     *
     * @default 32
     */
    readonly maxDepth?: number;
}

interface Pending {
    readonly value: unknown;
    readonly depth: number;
    readonly relation: ErrorRelation;
}

const DEFAULT_MAX_DEPTH = 32;
const INDENT_WIDTH = 4;
/**
 * Deepest level `formatError` indents further than its parent. Below it, every level has the same
 * indent as this one.
 *
 * Indenting every level by its depth makes the output grow with the square of the depth: a
 * 10,000-deep chain needs hundreds of MB, past the longest string a runtime can build, and
 * `formatError` would throw. Capping the indent keeps the output linear in depth. The cap is the
 * default `maxDepth`, so a walk with default options is always indented in full.
 */
const MAX_INDENT_DEPTH = DEFAULT_MAX_DEPTH;

/**
 * The `cause` and `errors` entries of an error, in the order they are visited.
 *
 * @param error - parent whose `cause` and `errors` to list
 * @param depth - how far the children are from the root
 * @returns its children, cause first
 */
const childrenOf = (error: Error, depth: number): Pending[] => {
    const children: Pending[] = [];
    // `in` rather than `!== undefined`: `throw undefined` is a valid cause
    if (hasProperty(error, 'cause')) {
        children.push({ depth, relation: 'cause', value: safeGet(error, 'cause') });
    }
    const errors = safeGet(error, 'errors');
    try {
        // Copying can run Proxy traps, and `Array.isArray` throws on a revoked Proxy
        if (Array.isArray(errors)) {
            for (const value of errors as unknown[]) {
                children.push({ depth, value, relation: 'aggregate' });
            }
        }
    } catch {
        // A revoked Proxy has no errors to walk
    }
    return children;
};

/**
 * `walkErrors`, with the stack of each Error it creates starting at the call to `entry`.
 *
 * @param value - a caught value
 * @param options - {@link WalkOptions}
 * @param entry - the public function the caller called, which must be on the stack while iterating
 * @yields {ErrorNode} each error in the tree, starting with `value` itself
 */
const walk = function* (
    value: unknown,
    options: WalkOptions,
    entry: StackEntry
): Generator<ErrorNode, void, undefined> {
    const { maxDepth = DEFAULT_MAX_DEPTH } = options;
    const seen = new WeakSet<object>();
    // A stack rather than recursion, so a very deep chain can't overflow the call stack
    const pending: Pending[] = [{ depth: 0, relation: 'root', value }];

    for (let next = pending.pop(); next; next = pending.pop()) {
        if (isObject(next.value)) {
            if (seen.has(next.value)) {
                continue;
            }
            seen.add(next.value);
        }
        const error = convertError(next.value, entry);
        const children = childrenOf(error, next.depth + 1);
        const isTruncated = next.depth >= maxDepth && children.length > 0;

        yield { error, depth: next.depth, relation: next.relation, truncated: isTruncated };

        if (!isTruncated) {
            // Reversed, so the first child is popped first
            pending.push(...children.toReversed());
        }
    }
};

/**
 * Visits an error, its `cause` chain and the `errors` of any `AggregateError`, depth first. Never
 * throws.
 *
 * Every value is converted with `toError`, so a cause that isn't an Error still appears. A value
 * already visited is skipped, so a circular chain ends.
 *
 * @param value - a caught value
 * @param options - {@link WalkOptions}
 * @yields {ErrorNode} each error in the tree, starting with `value` itself
 */
export const walkErrors = function* (
    value: unknown,
    options: WalkOptions = {}
): Generator<ErrorNode, void, undefined> {
    // Delegating keeps this generator on the stack while `walk` runs, so stacks can start at it
    yield* walk(value, options, walkErrors);
};

const labels: Readonly<Record<ErrorRelation, string>> = {
    aggregate: '- ',
    cause: 'Caused by: ',
    root: '',
};

/**
 * The stack of an error, starting with its `name: message` line.
 *
 * V8 starts `stack` with that line, but Firefox and Safari don't, and a rebuilt or hand-written stack
 * may not either.
 *
 * @param error - error to describe
 * @returns its stack, or just its header when it has none
 */
const describe = (error: Error): string => {
    const name = safeGet(error, 'name');
    const message = getErrorMessage(error);
    const nameText = safeStringify(name);
    const header = message ? `${nameText}: ${message}` : nameText;

    const stack = safeGet(error, 'stack');
    if (typeof stack !== 'string' || stack === '') {
        return header;
    }
    return stack.startsWith(header) ? stack : `${header}\n${stack}`;
};

/**
 * Formats an error with every cause and `AggregateError` entry, indented by depth up to
 * {@link MAX_INDENT_DEPTH}. Never throws.
 *
 * Each error is printed as its stack, with causes labeled `Caused by:` and `AggregateError` entries
 * labeled `-`.
 *
 * @param value - a caught value
 * @param options - {@link WalkOptions}
 * @returns a multi-line report
 */
export const formatError = (value: unknown, options: WalkOptions = {}): string => {
    const lines: string[] = [];
    for (const { error, depth, relation, truncated } of walk(value, options, formatError)) {
        const indent = ' '.repeat(INDENT_WIDTH * Math.min(depth, MAX_INDENT_DEPTH));
        // `split` always returns at least one line, so the default is only for the type checker
        const [first = '', ...rest] = describe(error).split('\n');
        lines.push(`${indent}${labels[relation]}${first}`, ...rest.map(line => indent + line));
        if (truncated) {
            lines.push(`${indent}    … more causes omitted (maxDepth: ${depth})`);
        }
    }
    return lines.join('\n');
};
