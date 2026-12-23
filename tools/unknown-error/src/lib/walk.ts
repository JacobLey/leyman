import type { StackEntry } from '#to-error';
import { hasProperty, isObject, safeGet, safeGetOwn, safeStringify } from '#safe';
import { convertError, getErrorMessage, unwrapErrorEvent } from '#to-error';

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
     * `true` when `maxDepth` stopped the walk here, so this error's own cause and errors were skipped, or when the
     * walk had visited 100,000 entries of `errors`, so the rest of this error's were.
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
/**
 * Most entries of `errors` one walk visits, over every error in it.
 *
 * `maxDepth` alone doesn't bound a walk whose errors each have several more: an `errors` getter that makes two new
 * errors on each read has 8 billion within 32 levels. A `cause` needs no count, as each error has only one.
 */
const MAX_AGGREGATE_ERRORS = 100_000;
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

interface Children {
    /**
     * The `cause` first, then the entries of `errors`.
     */
    readonly children: readonly Pending[];
    /**
     * How many of `children` are entries of `errors`.
     */
    readonly errorCount: number;
    /**
     * Whether `errors` has more entries than were asked for.
     */
    readonly hasMore: boolean;
}

/**
 * The `cause` and `errors` entries of an error, in the order they are visited.
 *
 * @param error - parent whose `cause` and `errors` to list
 * @param depth - how far the children are from the root
 * @param maxErrors - most entries of `errors` to read
 * @returns its children
 */
const childrenOf = (error: Error, depth: number, maxErrors: number): Children => {
    const children: Pending[] = [];
    let errorCount = 0;
    let hasMore = false;
    // `in` rather than `!== undefined`: `throw undefined` is a valid cause
    if (hasProperty(error, 'cause')) {
        children.push({ depth, relation: 'cause', value: safeGet(error, 'cause') });
    }
    const errors = safeGet(error, 'errors');
    try {
        // Copying can run Proxy traps, and `Array.isArray` throws on a revoked Proxy
        if (Array.isArray(errors)) {
            for (const value of errors as unknown[]) {
                if (errorCount === maxErrors) {
                    hasMore = true;
                    break;
                }
                children.push({ depth, value, relation: 'aggregate' });
                errorCount++;
            }
        }
    } catch {
        // A revoked Proxy has no errors to walk
    }
    return { children, errorCount, hasMore };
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
    let errorsLeft = MAX_AGGREGATE_ERRORS;

    for (let next = pending.pop(); next; next = pending.pop()) {
        const thrown = unwrapErrorEvent(next.value);
        if (isObject(thrown)) {
            if (seen.has(thrown)) {
                continue;
            }
            seen.add(thrown);
        }
        const error = convertError(thrown, entry);
        const isDeepest = next.depth >= maxDepth;
        // The deepest level only needs to know whether there are any
        const { children, errorCount, hasMore } = childrenOf(
            error,
            next.depth + 1,
            isDeepest ? 0 : errorsLeft
        );

        yield {
            error,
            depth: next.depth,
            relation: next.relation,
            truncated: hasMore || (isDeepest && children.length > 0),
        };

        errorsLeft -= errorCount;
        // Reversed, so the first child is popped first. Pushed one by one, since a call takes only so many arguments.
        if (!isDeepest) {
            for (const child of children.toReversed()) {
                pending.push(child);
            }
        }
    }
};

/**
 * Visits an error, its `cause` chain and the `errors` of any `AggregateError`, depth first. Never
 * throws.
 *
 * Every value is converted with `toError`, so a cause that isn't an Error still appears. A value
 * already visited is skipped, so a circular chain ends. At most 100,000 entries of `errors` are visited, over the whole
 * walk.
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
 * may not either. The line may also have another name: V8 can write it when the error is created, before a constructor
 * sets `name`, and Node.js adds a code to it (`TypeError [ERR_INVALID_ARG_TYPE]: …`).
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
    if (stack.startsWith(header)) {
        return stack;
    }
    const nameLength = message ? stack.indexOf(`: ${message}`) : -1;
    const stackName = stack.slice(0, Math.max(nameLength, 0));
    if (!stackName || stackName.includes('\n')) {
        return `${header}\n${stack}`;
    }
    return stackName.startsWith(nameText) ? stack : nameText + stack.slice(nameLength);
};

/**
 * Formats an error with every cause and `AggregateError` entry, indented by depth up to
 * {@link MAX_INDENT_DEPTH}. Never throws.
 *
 * Each error is printed as its stack, with causes labeled `Caused by:` and `AggregateError` entries
 * labeled `-`. An error's own `code`, such as Node.js's `ECONNREFUSED`, follows its stack.
 *
 * @param value - a caught value
 * @param options - {@link WalkOptions}
 * @returns a multi-line report
 */
export const formatError = (value: unknown, options: WalkOptions = {}): string => {
    const { maxDepth = DEFAULT_MAX_DEPTH } = options;
    const lines: string[] = [];
    for (const { error, depth, relation, truncated } of walk(value, options, formatError)) {
        const indent = ' '.repeat(INDENT_WIDTH * Math.min(depth, MAX_INDENT_DEPTH));
        const text = describe(error).split('\n').join(`\n${indent}`);
        lines.push(`${indent}${labels[relation]}${text}`);
        // A `DOMException` inherits a number that only repeats its name, so not that
        const code = safeGetOwn(error, 'code');
        if (typeof code === 'string' || typeof code === 'number') {
            lines.push(
                `${indent}    code: ${typeof code === 'string' ? JSON.stringify(code) : code}`
            );
        }
        if (!truncated) {
            continue;
        }
        const omitted =
            depth >= maxDepth
                ? `causes omitted (maxDepth: ${depth})`
                : `errors omitted (a walk visits ${MAX_AGGREGATE_ERRORS})`;
        lines.push(`${indent}    … more ${omitted}`);
    }
    return lines.join('\n');
};
