import type { Row } from '@leyman/lamassu-random-policies';
import type {
    AuditEntry,
    CandidateRequest,
    CodeImplementation,
    CodeImplementations,
    Gate,
    PageOrder,
    Policy,
    PolicyTypes,
} from 'lamassu';
import type {
    FetchBehavior,
    GeneratedCall,
    GeneratedCase,
    PagingCall,
} from '#test/helpers/case.js';
import {
    createGate,
    LamassuApplyError,
    LamassuCodeRuleError,
    LamassuDeniedError,
    LamassuLoaderError,
    LamassuPolicyError,
    LamassuRowError,
    LamassuUsageError,
} from 'lamassu';
import { memorySources } from 'lamassu/testing';

/**
 * Runs a case on the TypeScript implementation as SPEC.md section 11 says to run a test vector, and records what it
 * did in a vector's form.
 */

class ThrownByCodeRuleError extends Error {
    public constructor() {
        super('The throw code rule ran');
        this.name = 'ThrownByCodeRuleError';
    }
}

/**
 * What a code rule does: the behaviors the test vectors define (SPEC.md section 11), which both harnesses provide.
 */
type CodeBehavior = 'even' | 'fact' | 'throw';

/**
 * A policy's code rules, by resource then name.
 */
export type CodeMap = Readonly<Record<string, Readonly<Record<string, CodeBehavior>>>>;

const behaviors: Readonly<Record<CodeBehavior, CodeImplementation>> = {
    even: row => {
        const [value] = Object.values(row);
        return Number.isSafeInteger(value) && (value as number) % 2 === 0;
    },
    fact: (_row, facts) => Object.values(facts)[0] === true,
    throw: () => {
        throw new ThrownByCodeRuleError();
    },
};

export const implementationsOf = (code: CodeMap): CodeImplementations =>
    Object.fromEntries(
        Object.entries(code).map(([resource, rules]) => [
            resource,
            Object.fromEntries(
                Object.entries(rules).map(([name, behavior]) => [name, behaviors[behavior]])
            ),
        ])
    );

const errorKinds = [
    [ThrownByCodeRuleError, 'thrown'],
    [LamassuUsageError, 'usage'],
    [LamassuRowError, 'row'],
    [LamassuLoaderError, 'loader'],
    [LamassuCodeRuleError, 'code-rule'],
    [LamassuApplyError, 'apply'],
] as const;

/**
 * Names the kind of an error a gate threw (SPEC.md section 9).
 *
 * @param error - what was thrown
 * @returns its kind
 * @throws {unknown} the error itself, when it is none of the library's
 */
const errorKind = (error: unknown): string => {
    if (error instanceof LamassuPolicyError) {
        return error.kind;
    }
    const known = errorKinds.find(([type]) => error instanceof type);
    if (known === undefined) {
        throw error;
    }
    return known[1];
};

const batches: Readonly<
    Record<FetchBehavior, (rows: readonly Row[], start: number, limit: number) => unknown>
> = {
    keys: (rows, start, limit) => ({ keys: rows.slice(start, start + limit) }),
    overfull: (rows, start, limit) => rows.slice(start, start + limit + 1),
    repeat: (rows, _start, limit) => rows.slice(0, limit),
    rows: (rows, start, limit) => rows.slice(start, start + limit),
};

/**
 * Compares two rows by an order's columns: numbers by value, strings by code unit, false before true, and nulls where
 * the order puts them.
 *
 * @param order - the columns to order by
 * @param a - a row
 * @param b - another
 * @returns negative, zero or positive
 */
const compareRows = (order: readonly PageOrder[], a: Row, b: Row): number => {
    for (const { column, direction, nulls } of order) {
        const [x, y] = [a[column] as number | null, b[column] as number | null];
        if (x === y) {
            continue;
        }
        if (x === null || y === null) {
            return (x === null) === (nulls === 'first') ? -1 : 1;
        }
        return x < y === (direction === 'asc') ? -1 : 1;
    }
    return 0;
};

const isKeyOf = (key: Row, row: Row): boolean =>
    Object.entries(key).every(([column, value]) => row[column] === value);

const fetcherOf = (call: PagingCall, rows: readonly Row[], key: readonly string[]) => {
    let fetches = 0;
    return ({ after, limit, order }: CandidateRequest): unknown => {
        fetches += 1;
        let candidates = [...rows];
        for (const move of call.moves) {
            const moved = candidates.find(row => isKeyOf(move.key, row));
            if (moved !== undefined && move.fetch <= fetches) {
                candidates = [
                    ...candidates.filter(row => row !== moved),
                    { ...moved, ...move.set },
                ];
            }
        }
        let start = 0;
        if (order.length > 0) {
            const full = [...order, ...key.map(column => ({ column, direction: 'asc' as const }))];
            candidates.sort((a, b) => compareRows(full, a, b));
            start = candidates.findIndex(
                row => after === null || compareRows(full, row, after) > 0
            );
        } else if (after !== null) {
            const at = candidates.findIndex(row => isKeyOf(after, row));
            start = at === -1 ? -1 : at + 1;
        }
        return batches[call.fetch](candidates, start === -1 ? candidates.length : start, limit);
    };
};

/**
 * What the calls of a case share: the last approval, which `apply` applies.
 */
interface CaseState {
    approval: unknown;
}

interface Outcome {
    readonly result?: unknown;
    readonly error?: string;
}

const without = (value: object, names: readonly string[]): Row =>
    Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));

// What a call of the vectors holds beside the options its method takes
const notOptions = ['call', 'resource', 'rows', 'key', 'keys', 'fetch', 'moves', 'count'];

const callGate = async (
    gate: Gate<PolicyTypes>,
    call: Exclude<GeneratedCall, { readonly call: 'apply' }>,
    { rows, key, state }: { rows: readonly Row[]; key: readonly string[]; state: CaseState }
): Promise<unknown> => {
    const options = without(call, notOptions);
    const run = async (...given: readonly unknown[]): Promise<unknown> =>
        (gate[call.call] as (...args: readonly unknown[]) => unknown).call(
            gate,
            call.resource,
            ...given
        );
    switch (call.call) {
        case 'page':
        case 'countVisible': {
            return run({ ...options, cursor: 'unsafePlain', fetch: fetcherOf(call, rows, key) });
        }
        case 'countExact': {
            return run({ ...options, count: () => call.count });
        }
        case 'authorize':
        case 'authorizeMany': {
            const result = (await run(call.request)) as Row;
            if (result.outcome === 'approved') {
                state.approval = result.approval;
            }
            // The spec doesn't give an invalid write's message
            return without(result, ['message']);
        }
        case 'read': {
            return run(call.key, options);
        }
        case 'fromKeys': {
            return run(call.keys, options);
        }
        case 'scope': {
            return run(options);
        }
        case 'explain':
        case 'filter':
        case 'fromCopies':
        case 'require': {
            return run(call.rows, options);
        }
        default: {
            throw new TypeError('The case has a call the harness does not run');
        }
    }
};

const outcomeOf = async (run: () => Promise<unknown>): Promise<Outcome> => {
    try {
        return { result: await run() };
    } catch (error) {
        // A denial is recorded as a result, with its verdicts
        return error instanceof LamassuDeniedError
            ? { result: { error: 'denied', verdicts: error.verdicts } }
            : { error: errorKind(error) };
    }
};

const applyLast = async (
    gate: Gate<PolicyTypes>,
    call: Extract<GeneratedCall, { readonly call: 'apply' }>,
    { approval }: CaseState
): Promise<Outcome & { readonly returns: unknown; readonly given?: unknown }> => {
    let recorded: { readonly returns: unknown; readonly given?: unknown } = { returns: [] };
    const outcome = await outcomeOf(async () =>
        gate.apply(approval as never, given => {
            recorded = { given, returns: call.returns(given) };
            return recorded.returns;
        })
    );
    return { ...recorded, ...outcome };
};

/**
 * A case with what the gate did, as a test vector holds it.
 */
export interface CaseVector {
    readonly name: string;
    readonly policy: string;
    readonly createError?: string;
    readonly calls: readonly (Outcome & { readonly call: string })[];
}

/**
 * Runs a case.
 *
 * @param policy - what `definePolicy` returned for the case's policy
 * @param names - what the case and its policy are called in the vectors
 * @param names.name - the case, which a difference is reported under
 * @param names.policy - an id in `policies.json`
 * @param generated - the world, principal and calls
 * @returns the case as a vector
 */
export const runCase = async (
    policy: Policy,
    names: { readonly name: string; readonly policy: string },
    generated: GeneratedCase
): Promise<CaseVector> => {
    const { world, principal, now } = generated;
    const { sources, log } = memorySources(policy, world);
    const audit: AuditEntry[] = [];
    const recorded = { ...names, world, principal, now, log, audit };
    let gate: Gate<PolicyTypes>;
    try {
        gate = createGate(policy, {
            now,
            sources,
            principal: principal as never,
            audit: entry => {
                audit.push(entry);
            },
        });
    } catch (error) {
        return { ...recorded, createError: errorKind(error), calls: [] };
    }
    const state: CaseState = { approval: undefined };
    const calls: CaseVector['calls'][number][] = [];
    for (const call of generated.calls) {
        if (call.call === 'apply') {
            calls.push({ call: 'apply', ...(await applyLast(gate, call, state)) });
            continue;
        }
        const rows = world.resources?.[call.resource]?.rows ?? [];
        const { key } = policy.document.resources[call.resource]!;
        calls.push({
            ...call,
            ...(await outcomeOf(async () => callGate(gate, call, { rows, key, state }))),
        });
    }
    return { ...recorded, calls };
};
