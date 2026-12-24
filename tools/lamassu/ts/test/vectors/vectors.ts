import type { CodeImplementations } from '#internal/lib/analyze.js';
import type { PolicyDocument } from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { PageOrder } from '#internal/lib/paging.js';
import type { Policy } from '#internal/lib/policy.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type { Scope, ScopeFilter, ScopeTerm } from '#internal/lib/scope.js';
import type { Verdict } from '#internal/lib/verdict.js';
import type { WriteVerdict } from '#internal/lib/write.js';
import type {
    CodeBehavior,
    CodeMap,
    FetchBehavior,
    FetchMove,
    VectorCall,
    VectorCase,
} from '#test/vectors/cases.js';
import type { AllVectors } from '#test/vectors/files.js';
import * as fc from 'fast-check';
import {
    LamassuApplyError,
    LamassuCodeRuleError,
    LamassuDeniedError,
    LamassuLoaderError,
    LamassuPolicyError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
import { createGate, definePolicy, describePolicy, memorySources } from '#internal/lib/policy.js';
import { compareBy } from '#test/helpers/order.js';
import {
    isMissingRequired,
    randomPolicy,
    referenceVerdicts,
    subjectOf,
} from '#test/helpers/reference.js';
import { scopeLabPolicy, scopeLabPrincipal, scopeLabWorld } from '#test/helpers/scope-lab.js';
import { isInScope } from '#test/helpers/scope-memory.js';
import { domainWorld, randomPrincipal, randomWorld } from '#test/helpers/world.js';
import { cases, codeRules, invalidPolicies, policies } from '#test/vectors/cases.js';

type CallInput = VectorCall extends infer C
    ? C extends VectorCall
        ? Omit<C, 'expect'>
        : never
    : never;

/**
 * What the `throw` code rule of the vectors throws: a call failing with it is recorded as `thrown`.
 */
export class ThrownByCodeRuleError extends Error {
    public constructor() {
        super("The vectors' throw code rule ran");
        this.name = 'ThrownByCodeRuleError';
    }
}

// The fixed meanings of the vectors' code rules (SPEC.md section 11). A code rule gets its declared columns and facts
// in declaration order, so the first value is the first declared one
const behaviors: Readonly<Record<CodeBehavior, CodeImplementations[string][string]>> = {
    even: row => {
        const [value] = Object.values(row);
        return Number.isSafeInteger(value) && (value as number) % 2 === 0;
    },
    fact: (_row, facts) => Object.values(facts)[0] === true,
    throw: () => {
        throw new ThrownByCodeRuleError();
    },
};

/**
 * The implementations of a policy's code rules, from the behaviors the vectors give them.
 *
 * @param code - each code rule's behavior, by resource then name
 * @returns the implementations `definePolicy` takes
 */
export const implementationsOf = (code: CodeMap = {}): CodeImplementations =>
    Object.fromEntries(
        Object.entries(code).map(([resource, rules]) => [
            resource,
            Object.fromEntries(
                Object.entries(rules).map(([name, behavior]) => [name, behaviors[behavior]])
            ),
        ])
    );

/**
 * The error kind of SPEC.md section 9, or `thrown` for the error the vectors' `throw` code rule throws.
 *
 * @param error - thrown value
 * @returns its kind
 * @throws {unknown} the error itself when it is none of the library's kinds
 */
export const errorKind = (error: unknown): string => {
    if (error instanceof ThrownByCodeRuleError) {
        return 'thrown';
    }
    if (error instanceof LamassuPolicyError) {
        return error.kind;
    }
    const kinds: readonly (readonly [abstract new (...args: never[]) => Error, string])[] = [
        [LamassuUsageError, 'usage'],
        [LamassuRowError, 'row'],
        [LamassuLoaderError, 'loader'],
        [LamassuCodeRuleError, 'code-rule'],
        [LamassuDeniedError, 'denied'],
        [LamassuApplyError, 'apply'],
    ];
    const found = kinds.find(([type]) => error instanceof type);
    if (found === undefined) {
        throw error;
    }
    return found[1];
};

// eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is deliberate: the result must be JSON-safe data, dropping `undefined` and turning frozen objects into plain ones
const toJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

/**
 * A case's call as the vectors hold it: the input, and either the result or the error kind.
 */
export type CallVector = CallInput & {
    readonly result?: unknown;
    readonly error?: string;
    /**
     * For `apply`, what the applier was called with (absent when it wasn't).
     */
    readonly given?: unknown;
};

/**
 * A case as the vectors hold it.
 */
export interface CaseVector {
    readonly name: string;
    readonly policy: string;
    readonly world: MemoryWorld;
    readonly principal: Principal;
    readonly now: number;
    readonly createError?: string;
    readonly calls: readonly CallVector[];
    readonly log: readonly unknown[];
    readonly audit: readonly unknown[];
}

// eslint-disable-next-line jsdoc/require-returns-check -- It does return: `never` only makes it fit any call's options
/**
 * The view options of a call: a vector holds them flat, beside the call's other inputs.
 *
 * @param call - a filter, require, read, explain or fromCopies call, as the vectors hold it
 * @returns its `views` and, when given, `optional`
 */
const viewOptions = (
    call: Exclude<
        CallInput,
        {
            readonly call:
                | 'apply'
                | 'authorize'
                | 'authorizeMany'
                | 'unsafeBypass'
                | 'unsafeRawWrite'
                | 'unsafeUncheckedAggregate';
        }
    > & {
        readonly optional?: readonly string[];
    }
): never =>
    (call.optional === undefined
        ? { views: call.views }
        : { views: call.views, optional: call.optional }) as never;

/**
 * Runs a call that may fail with `LamassuDeniedError`, which the vectors record as a result with its verdicts.
 *
 * @param run - the call
 * @returns its result, or `{ error: 'denied', verdicts }`
 * @rejects {Error} any other error the call fails with, as it is
 */
const deniedAsResult = async (run: () => Promise<unknown>): Promise<unknown> => {
    try {
        return await run();
    } catch (error) {
        if (error instanceof LamassuDeniedError) {
            return { error: 'denied', verdicts: error.verdicts };
        }
        throw error;
    }
};

type Row = Readonly<Record<string, unknown>>;

// What each fetcher behavior returns, given the rows in order, where its batch starts and how many it was asked for
const batches: Readonly<
    Record<FetchBehavior, (rows: readonly Row[], start: number, limit: number) => unknown>
> = {
    // A row serves as its key: only its key columns are read
    keys: (rows, start, limit) => ({ keys: rows.slice(start, start + limit) }),
    overfull: (rows, start, limit) => rows.slice(start, start + limit + 1),
    repeat: (rows, _start, limit) => rows.slice(0, limit),
    rows: (rows, start, limit) => rows.slice(start, start + limit),
};

/**
 * A paging call's fetcher, as SPEC.md section 11 gives it. Without an order, the world's rows of the resource are its
 * order, and a batch starts after the row whose key is `after` (none when no row has it). With one, its order is the
 * world's rows sorted by the order then by key, and a batch starts at the first row after the position `after`, so a
 * position whose row is gone still has a place. From the call each move names on, its row holds the move's values and
 * comes last in the world's order.
 *
 * @param world - the case's world, whose rows of the resource the fetcher hands out
 * @param resource - the resource paged
 * @param behavior - what the fetcher does
 * @param key - the resource's key columns
 * @param moves - the rows that change between fetches
 * @returns a function of `{after, limit, order}` returning the batch
 */
const fetcherOf = (
    world: MemoryWorld,
    resource: string,
    behavior: FetchBehavior,
    key: readonly string[],
    moves: readonly FetchMove[] = []
) => {
    let calls = 0;
    return ({
        after,
        limit,
        order,
    }: {
        readonly after: Row | null;
        readonly limit: number;
        readonly order: readonly PageOrder[];
    }): unknown => {
        calls += 1;
        let given = world.resources?.[resource]?.rows ?? [];
        for (const move of moves) {
            if (move.fetch > calls) {
                continue;
            }
            const isMoved = (row: Row): boolean =>
                key.every(column => row[column] === move.key[column]);
            const moved = given.find(row => isMoved(row))!;
            given = [...given.filter(row => !isMoved(row)), { ...moved, ...move.set }];
        }
        if (order.length > 0) {
            const compare = compareBy(order, key);
            const sorted = given.toSorted(compare);
            const start = sorted.findIndex(row => after === null || compare(row, after) > 0);
            return batches[behavior](sorted, start === -1 ? sorted.length : start, limit);
        }
        let start = 0;
        if (after !== null) {
            const at = given.findIndex(row =>
                Object.entries(after).every(([column, value]) => row[column] === value)
            );
            start = at === -1 ? given.length : at + 1;
        }
        return batches[behavior](given, start, limit);
    };
};

/**
 * The options a vector's call gives a gate call as they are, leaving out the ones it doesn't have.
 *
 * @param call - the call as the vectors hold it
 * @param names - the options to copy
 * @returns the options the call has
 */
const given = (call: object, names: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(
        names.filter(name => Object.hasOwn(call, name)).map(name => [name, (call as Row)[name]])
    );

/**
 * What a case's calls share: the last approval its writes returned, which `apply` applies, and what the applier was
 * called with.
 */
interface CaseState {
    approval: unknown;
    given: unknown;
}

/**
 * Runs a write of the vectors, keeping its approval for a later `apply`. An `invalid` outcome is recorded without its
 * message, which SPEC.md doesn't specify.
 *
 * @param state - the case's state, which keeps the approval
 * @param write - calls `authorize` or `authorizeMany`
 * @returns its result
 */
const written = async (state: CaseState, write: () => Promise<unknown>): Promise<unknown> => {
    const result = (await write()) as Readonly<Record<string, unknown>>;
    if (result.outcome === 'approved') {
        state.approval = result.approval;
    }
    return result.outcome === 'invalid'
        ? Object.fromEntries(Object.entries(result).filter(([field]) => field !== 'message'))
        : result;
};

const callGate = async (
    gate: ReturnType<typeof createGate>,
    call: CallInput,
    world: MemoryWorld,
    state: CaseState,
    policy: Policy
): Promise<unknown> => {
    const keyOf = (resource: string): readonly string[] =>
        policy.document.resources[resource]?.key ?? [];
    switch (call.call) {
        case 'filter': {
            return gate.filter(call.resource, call.rows, viewOptions(call));
        }
        case 'require': {
            return deniedAsResult(async () =>
                gate.require(call.resource, call.rows, viewOptions(call))
            );
        }
        case 'read': {
            return gate.read(call.resource, call.key, viewOptions(call));
        }
        case 'explain': {
            return gate.explain(call.resource, call.rows, viewOptions(call));
        }
        case 'fromCopies': {
            return gate.fromCopies(call.resource, call.rows, viewOptions(call));
        }
        case 'unsafeBypass': {
            return gate.unsafeBypass(call.resource, call.rows, { reason: call.reason as string });
        }
        case 'scope': {
            return gate.scope(call.resource, { views: call.views as [string, ...string[]] });
        }
        case 'fromKeys': {
            const views: object = viewOptions(call);
            const options = call.mode === undefined ? views : { ...views, mode: call.mode };
            return deniedAsResult(async () =>
                gate.fromKeys(call.resource, call.keys as never, options as never)
            );
        }
        case 'page': {
            return gate.page(call.resource, {
                ...(viewOptions(call) as object),
                ...given(call, ['limit', 'after', 'batchSize', 'maxFetches', 'order']),
                fetch: fetcherOf(
                    world,
                    call.resource,
                    call.fetch,
                    keyOf(call.resource),
                    call.moves
                ),
                cursor: 'unsafePlain',
            } as never);
        }
        case 'countVisible': {
            return gate.countVisible(call.resource, {
                ...(viewOptions(call) as object),
                ...given(call, ['after', 'batchSize', 'maxFetches', 'order']),
                fetch: fetcherOf(
                    world,
                    call.resource,
                    call.fetch,
                    keyOf(call.resource),
                    call.moves
                ),
                cursor: 'unsafePlain',
            } as never);
        }
        case 'countExact': {
            return gate.countExact(call.resource, {
                views: call.views as [string, ...string[]],
                count: () => call.count as number,
            });
        }
        case 'unsafeUncheckedAggregate': {
            return gate.unsafeUncheckedAggregate(
                call.resource,
                { reason: call.reason as string },
                () => call.value
            );
        }
        case 'authorize': {
            return written(state, async () => gate.authorize(call.resource, call.request as never));
        }
        case 'authorizeMany': {
            return written(state, async () =>
                gate.authorizeMany(call.resource, call.request as never)
            );
        }
        case 'apply': {
            return gate.apply(state.approval as never, write => {
                state.given = write;
                return call.returns;
            });
        }
        case 'unsafeRawWrite': {
            return gate.unsafeRawWrite(
                call.resource,
                { reason: call.reason as string },
                () => call.value
            );
        }
        default: {
            throw new TypeError(`Unknown call ${String((call as { call: unknown }).call)}`);
        }
    }
};

/**
 * Runs a case as SPEC.md section 11 says: one gate, sources from the world, every call in order.
 *
 * @param policy - the compiled policy the case is run against
 * @param vectorCase - the case's world, principal, clock and calls to run
 * @returns the case with every result, the load log and the audit entries
 */
export const runCase = async (
    policy: Policy,
    vectorCase: Omit<VectorCase, 'calls'> & { readonly calls: readonly CallInput[] }
): Promise<CaseVector> => {
    const audit: AuditEntry[] = [];
    const base = {
        name: vectorCase.name,
        policy: vectorCase.policy,
        world: vectorCase.world,
        principal: vectorCase.principal,
        now: vectorCase.now,
    };
    let gate: ReturnType<typeof createGate>;
    let log: readonly unknown[] = [];
    try {
        // A world with a fact or resource the policy doesn't declare gives a source the gate refuses: memorySources
        // refuses it first, with the same kind of error
        const memory = memorySources(policy, vectorCase.world);
        ({ log } = memory);
        const { sources } = memory;
        gate = createGate(policy, {
            sources,
            principal: vectorCase.principal as never,
            now: vectorCase.now,
            audit: entry => {
                audit.push(entry);
            },
        });
    } catch (error) {
        return toJson({
            ...base,
            createError: errorKind(error),
            calls: [],
            log,
            audit,
        }) as CaseVector;
    }
    const calls: CallVector[] = [];
    const state: CaseState = { approval: undefined, given: undefined };
    for (const call of vectorCase.calls) {
        // A call from the vectors carries its result: only the input is run
        const input = Object.fromEntries(
            Object.entries(call).filter(
                ([key]) => !['error', 'expect', 'given', 'result'].includes(key)
            )
        ) as CallInput;
        state.given = undefined;
        let outcome: { readonly error: string } | { readonly result: unknown };
        try {
            outcome = { result: await callGate(gate, input, vectorCase.world, state, policy) };
        } catch (error) {
            outcome = { error: errorKind(error) };
        }
        calls.push({
            ...input,
            ...(state.given !== undefined && { given: state.given }),
            ...outcome,
        });
    }
    return toJson({ ...base, calls, log, audit }) as CaseVector;
};

const symbols: Readonly<Record<string, string>> = {
    eq: '=',
    ne: '<>',
    lt: '<',
    le: '<=',
    gt: '>',
    ge: '>=',
    in: 'in',
    intersects: '&&',
};

const renderTerm = (term: ScopeTerm): string => {
    if ('column' in term) {
        return term.column;
    }
    if ('field' in term) {
        return `@.${term.field}`;
    }
    return 'element' in term ? '@' : JSON.stringify(term.value);
};

/**
 * Writes a scope filter out short, for a hand-written expectation: `@` is a related set's element, `@.f` a related
 * record's field.
 *
 * @param filter - a scope's branch or filter, or part of one
 * @returns its text
 */
const renderFilter = (filter: ScopeFilter): string => {
    if ('const' in filter) {
        return String(filter.const);
    }
    if ('and' in filter || 'or' in filter) {
        const op = 'and' in filter ? ' and ' : ' or ';
        const parts = ('and' in filter ? filter.and : filter.or).map(part => renderFilter(part));
        return `(${parts.join(op)})`;
    }
    if ('not' in filter) {
        return `not ${renderFilter(filter.not)}`;
    }
    if ('isNull' in filter) {
        return `${renderTerm(filter.isNull)} is null`;
    }
    if ('related' in filter || 'unrelated' in filter) {
        const { fact, where } = 'related' in filter ? filter.related : filter.unrelated;
        return `${'related' in filter ? 'some' : 'no'} ${fact}[${renderFilter(where)}]`;
    }
    if ('visible' in filter) {
        const { view, via, where } = filter.visible;
        return `${via.join(',')} in ${view}[${renderFilter(where)}]`;
    }
    const [op, [left, right]] = Object.entries(filter)[0]!;
    return `${renderTerm(left)} ${symbols[op]!} ${renderTerm(right)}`;
};

/**
 * Writes a scope out short: whether it is exact, each branch, and the filter.
 *
 * @param scope - a scope the gate derived
 * @returns its text
 */
export const renderScope = (scope: Scope): string =>
    `${scope.exact ? 'exact' : 'widened'}: ${scope.branches.map(branch => renderFilter(branch)).join(' | ') || 'nothing'}; ${renderFilter(scope.filter)}`;

const keyText = (key: Readonly<Record<string, unknown>>): string => Object.values(key).join('/');

/**
 * Restates a write's result in the short form of `VectorCall`'s `expect`.
 *
 * @param result - what `authorize` or `authorizeMany` returned
 * @returns the short form
 */
const summarizeWrite = (result: {
    readonly outcome: string;
    readonly approval?: unknown;
    readonly deniedCount?: number;
    readonly column?: string;
    readonly index?: number | null;
    readonly verdicts?: readonly WriteVerdict[];
}): string | string[] => {
    switch (result.outcome) {
        case 'approved': {
            const approval = result.approval as {
                readonly op: string;
                readonly keys: readonly Readonly<Record<string, unknown>>[];
            };
            const approved = `approved ${[approval.op, ...approval.keys.map(key => keyText(key))].join(' ')}`;
            return result.deniedCount === undefined
                ? approved
                : `${approved}, denied ${String(result.deniedCount)}`;
        }
        case 'invalid': {
            const at =
                result.index === undefined || result.index === null
                    ? ''
                    : ` at ${String(result.index)}`;
            return `invalid ${result.column!}${at}`;
        }
        case 'forbidden': {
            return [
                'forbidden',
                ...result.verdicts!.map(verdict => {
                    const by =
                        'rule' in verdict.decidedBy
                            ? `${verdict.decidedBy.kind}:${verdict.decidedBy.rule}`
                            : verdict.decidedBy.kind;
                    return `${verdict.check} ${by}${verdict.definite ? '' : '?'}`;
                }),
            ];
        }
        default: {
            return result.outcome;
        }
    }
};

const describeVerdict = (verdict: Verdict): string => {
    const id = Object.values(verdict.key).join(',');
    const by =
        'rule' in verdict.decidedBy
            ? `${verdict.decidedBy.kind}:${verdict.decidedBy.rule}`
            : verdict.decidedBy.kind;
    // `deny?` is a denial on unknowns (`definite: false`)
    return `${id} ${verdict.view} ${verdict.decision}${verdict.definite ? '' : '?'} ${by} ${verdict.tier}`;
};

/**
 * Restates a computed result in the short form a case's `expect` is written in.
 *
 * @param call - the call, with its result
 * @returns the short form
 * @throws {TypeError} when the call is of a kind the vectors don't define
 */
const summarize = (call: CallVector): unknown => {
    if (call.error !== undefined) {
        return { error: call.error };
    }
    const result = call.result as Record<string, unknown>;
    switch (call.call) {
        case 'filter': {
            return (result.visible as { id: string }[]).map(row => row.id);
        }
        case 'fromKeys': {
            if (call.mode === 'filter') {
                return (result.visible as { id: string }[]).map(row => row.id);
            }
            return result.error === undefined
                ? (call.result as { id: string }[]).map(row => row.id)
                : { error: 'denied' };
        }
        case 'require': {
            return result.error === undefined
                ? (call.result as { id: string }[]).map(row => row.id)
                : { error: 'denied' };
        }
        case 'read': {
            return result.found;
        }
        case 'scope': {
            return renderScope(call.result as Scope);
        }
        case 'page': {
            const { visible, nextCursor } = result as { visible: Row[]; nextCursor: unknown };
            return { visible: visible.map(row => row.id), nextCursor };
        }
        case 'countVisible':
        case 'countExact':
        case 'unsafeRawWrite':
        case 'unsafeUncheckedAggregate': {
            return call.result;
        }
        case 'authorize':
        case 'authorizeMany': {
            return summarizeWrite(result as Parameters<typeof summarizeWrite>[0]);
        }
        case 'apply': {
            return result.outcome;
        }
        case 'unsafeBypass': {
            return (call.result as { id: string }[]).map(row => row.id);
        }
        case 'explain': {
            return (call.result as Verdict[]).map(verdict => describeVerdict(verdict));
        }
        case 'fromCopies': {
            const status = (keys: unknown, label: string) =>
                (keys as { id: string }[]).map(key => [key.id, label] as const);
            const rows = [
                ...status(
                    (result.allowed as unknown[]).map(row => row),
                    'allowed'
                ),
                ...status(result.denied, 'denied'),
                ...status(result.recheck, 'recheck'),
            ];
            const order = (
                call as CallInput & { readonly rows: readonly { readonly id?: unknown }[] }
            ).rows.map(row => row.id);
            return rows
                .toSorted((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
                .map(([id, label]) => `${id} ${label}`);
        }
        default: {
            throw new TypeError(`Unknown call ${String((call as { call: unknown }).call)}`);
        }
    }
};

const isSameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const generatedCases = (): VectorCase[] => {
    const maybe = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | null> =>
        fc.option(arbitrary, { nil: null });
    const ids = ['d1', 'd2', 'd3', 'd4'];
    const world = fc.record({
        memberWorkspaces: fc.subarray(['w1', 'w2']),
        adminOrgs: fc.subarray(['acme', 'holding', 'other']),
        suspended: fc.boolean(),
        shares: fc.tuple(
            ...ids.map(() =>
                maybe(
                    fc.record({
                        views: fc.subarray(['envelope', 'body']),
                        expiresAt: maybe(fc.constantFrom(500, 1500, 2500)),
                    })
                )
            )
        ),
        holds: fc.tuple(...ids.map(() => fc.boolean())),
        withShare: fc.boolean(),
    });
    const principal = fc.oneof(
        fc.constantFrom<Principal>({ kind: 'user', id: 'ada' }, { kind: 'user', id: 'bob' }),
        fc
            .subarray([
                'document.envelope',
                'document.body',
                'folder.envelope',
                'attachment.content',
            ])
            .map(
                (scope): Principal => ({
                    kind: 'delegated',
                    user: 'ada',
                    agent: 'assistant',
                    scope,
                })
            ),
        fc
            .subarray([
                'document.envelope',
                'document.body',
                'folder.envelope',
                'attachment.content',
            ])
            .map((scope): Principal => ({ kind: 'service', name: 'digest', about: 'bob', scope })),
        fc
            .subarray([
                'document.envelope',
                'document.body',
                'folder.envelope',
                'attachment.content',
            ])
            .map(
                (scope): Principal => ({
                    kind: 'unbounded-service',
                    name: 'indexer',
                    reason: 'search index',
                    scope,
                })
            )
    );
    const base = structuredClone(domainWorld) as unknown as {
        facts: Record<string, unknown>;
        resources: { document: { facts: Record<string, unknown> } };
    };
    return fc
        .sample(fc.tuple(world, principal, fc.constantFrom(1000, 2000)), {
            seed: 20_261_210,
            numRuns: 12,
        })
        .map(([values, who, now], index): VectorCase => {
            const caseWorld = structuredClone(base);
            caseWorld.facts = {
                memberWorkspaces: values.memberWorkspaces,
                adminOrgs: values.adminOrgs,
                suspended: values.suspended,
            };
            caseWorld.resources.document.facts.legalHold = ids.map((id, at) => ({
                key: { id },
                value: values.holds[at],
            }));
            if (values.withShare) {
                caseWorld.resources.document.facts.share = ids.map((id, at) => ({
                    key: { id },
                    value: values.shares[at],
                }));
            } else {
                delete caseWorld.resources.document.facts.share;
            }
            const rows = domainWorld.resources.document.rows;
            const attachments = domainWorld.resources.attachment.rows;
            return {
                now,
                name: `Generated ${index + 1}`,
                policy: 'domain',
                world: caseWorld as MemoryWorld,
                principal: who,
                calls: [
                    {
                        rows,
                        call: 'explain',
                        resource: 'document',
                        views: ['envelope', 'body'],
                        expect: [],
                    },
                    {
                        rows,
                        call: 'filter',
                        resource: 'document',
                        views: ['envelope'],
                        optional: ['body'],
                        expect: [],
                    },
                    {
                        call: 'explain',
                        resource: 'attachment',
                        rows: attachments,
                        views: ['content'],
                        expect: [],
                    },
                    {
                        rows,
                        call: 'fromCopies',
                        resource: 'document',
                        views: ['envelope'],
                        expect: [],
                    },
                ],
            };
        });
};

/**
 * Cases on random policies over the example domain's schema, each in a random world (which may leave out a source a
 * deny rule reads, so the gate refuses to start), deciding every resource's rows.
 *
 * @returns the policies by id, and the cases using them
 */
const randomPolicyCases = (): {
    readonly policies: Readonly<Record<string, PolicyDocument>>;
    readonly cases: readonly (VectorCase & { readonly withoutLoad: readonly string[] })[];
} => {
    const samples = fc.sample(
        fc.tuple(randomPolicy, randomWorld, randomPrincipal, fc.constantFrom(1000, 2000)),
        { seed: 20_261_211, numRuns: 6 }
    );
    const generated: Record<string, PolicyDocument> = {};
    const randomCases = samples.map(([policy, random, principal, now], index) => {
        const id = `random${index + 1}`;
        generated[id] = policy;
        const views = {
            document: ['envelope', 'body'],
            folder: ['envelope'],
            attachment: ['content'],
        };
        return {
            principal,
            now,
            name: `Random policy ${index + 1}`,
            policy: id,
            // A resource the world leaves without a loader gets no rows, so it has no load
            world: {
                ...random.world,
                resources: Object.fromEntries(
                    Object.entries(random.world.resources ?? {}).map(([name, resource]) => [
                        name,
                        random.withoutLoad.includes(name as never)
                            ? { facts: resource.facts ?? {} }
                            : resource,
                    ])
                ),
            },
            withoutLoad: random.withoutLoad,
            // Each request is explained, then scoped: every row allowed is in the scope, and only those when exact
            calls: Object.entries(views).flatMap(([resource, names]): VectorCall[] => [
                {
                    resource,
                    call: 'explain',
                    rows: random.rows[resource as keyof typeof random.rows],
                    views: names,
                    expect: [],
                },
                { resource, call: 'scope', views: names, expect: '' },
            ]),
        };
    });
    return { policies: generated, cases: randomCases };
};

// The scope lab's code rules, as the vectors' behaviors
const scopeLabCodeMap: CodeMap = { item: { even: 'even', cleared: 'fact' } };

/**
 * Random scope lab policies (`test/helpers/scope-lab.ts`), each with several worlds and principals, for scope
 * derivation over what the example domain lacks: set columns, correlated facts, a nullable fact key, an opaque fact and
 * code. Each case derives the scope for each choice of views; the rows each allows are checked apart, by a gate of
 * their own, so the vectors hold only the scopes.
 *
 * @returns the policies by id, and the cases
 */
// Users half the time, whose allow rules are in play, as most of a policy is
const labPrincipal = fc.oneof(
    scopeLabPrincipal.filter(principal => principal.kind === 'user'),
    scopeLabPrincipal
);

const scopeLabCases = (): {
    readonly policies: Readonly<Record<string, PolicyDocument>>;
    readonly cases: readonly (VectorCase & {
        readonly rows: readonly Readonly<Record<string, unknown>>[];
    })[];
} => {
    const samples = fc.sample(
        fc.tuple(
            scopeLabPolicy,
            fc.array(fc.tuple(scopeLabWorld, labPrincipal, fc.integer({ min: 0, max: 4 })), {
                minLength: 6,
                maxLength: 6,
            })
        ),
        { seed: 20_261_213, numRuns: 40 }
    );
    const generated: Record<string, PolicyDocument> = {};
    const labCases = samples.flatMap(([policy, settings], index) => {
        const id = `scopeLab${index + 1}`;
        generated[id] = policy;
        return settings.map(([{ world, rows }, principal, now], at) => ({
            world,
            principal,
            now,
            rows,
            name: `Scope lab ${index + 1}, setting ${at + 1}`,
            policy: id,
            calls: [['base'], ['full'], ['full', 'base']].map(
                (views): VectorCall => ({ views, resource: 'item', call: 'scope', expect: '' })
            ),
        }));
    });
    return { policies: generated, cases: labCases };
};

/**
 * Checks a random case's scope against the rows the gate allowed: each is in it, and when it is exact no other row is.
 *
 * @param vectorCase - the case, for its name, world and principal
 * @param vectorCase.name - what the case is named in the vectors
 * @param vectorCase.world - its world
 * @param vectorCase.principal - its principal
 * @param setting - the case's policy
 * @param setting.policy - the policy document
 * @param scope - the scope the gate derived
 * @param rows - every row of its resource, whether or not the world has a loader of them
 * @param allowed - the rows the gate allowed, by the call before
 * @throws {Error} when the scope disagrees with the gate
 */
const checkScope = (
    vectorCase: {
        readonly name: string;
        readonly world: MemoryWorld;
        readonly principal: Principal;
    },
    setting: { readonly policy: PolicyDocument },
    scope: Scope,
    rows: readonly Readonly<Record<string, unknown>>[],
    allowed: readonly Readonly<Record<string, unknown>>[]
): void => {
    const world = {
        policy: setting.policy,
        world: vectorCase.world,
        subject: subjectOf(vectorCase.principal),
    };
    const inScope = rows.filter(row => isInScope(world, scope, row));
    const isAllowed = (row: Readonly<Record<string, unknown>>) =>
        allowed.some(other => other.id === row.id);
    if (
        allowed.some(row => inScope.every(other => other.id !== row.id)) ||
        (scope.exact && inScope.some(row => !isAllowed(row)))
    ) {
        throw new Error(
            `${vectorCase.name}: the scope of ${scope.resource} disagrees with the gate`
        );
    }
};

/**
 * Computes the test vectors from the hand-written cases (checking each against what was checked by hand) and the
 * generated ones.
 *
 * @param specVersion - the SPEC.md version the vectors are written against
 * @returns the vectors, as one value (`files.ts` splits them into files)
 * @rejects {Error} when a computed result disagrees with a hand-written expectation
 * @throws {Error} when a computed result disagrees with a hand-written expectation
 */
export const computeVectors = async (specVersion: string): Promise<AllVectors> => {
    const compiled = Object.fromEntries(
        Object.entries(policies).map(([id, document]) => [
            id,
            definePolicy(document, { code: implementationsOf(codeRules[id]) }),
        ])
    );
    const computed: CaseVector[] = [];
    // Every disagreement is reported at once, so one regeneration shows all the expectations a change moved
    const mismatches: string[] = [];
    for (const vectorCase of cases) {
        const result = await runCase(compiled[vectorCase.policy]!, vectorCase);
        for (const [index, call] of result.calls.entries()) {
            const expected = vectorCase.calls[index]?.expect;
            if (!isSameJson(summarize(call), expected)) {
                mismatches.push(
                    `${vectorCase.name}, call ${index + 1}: expected ${JSON.stringify(expected)}, computed ${JSON.stringify(summarize(call))}`
                );
            }
        }
        if (result.createError !== vectorCase.createError) {
            mismatches.push(
                `${vectorCase.name}: expected gate creation error ${String(vectorCase.createError)}, got ${String(result.createError)}`
            );
        }
        if (vectorCase.log !== undefined && !isSameJson(result.log, vectorCase.log)) {
            mismatches.push(
                `${vectorCase.name}: expected load log ${JSON.stringify(vectorCase.log)}, computed ${JSON.stringify(result.log)}`
            );
        }
        computed.push(result);
    }
    if (mismatches.length > 0) {
        throw new Error(mismatches.join('\n'));
    }
    for (const vectorCase of generatedCases()) {
        computed.push(await runCase(compiled[vectorCase.policy]!, vectorCase));
    }
    const random = randomPolicyCases();
    for (const [id, document] of Object.entries(random.policies)) {
        compiled[id] = definePolicy(document);
    }
    for (const { withoutLoad, ...vectorCase } of random.cases) {
        const result = await runCase(compiled[vectorCase.policy]!, vectorCase);
        // The naive reference model decides every unit with every fact known: the gate must agree
        const setting = {
            withoutLoad,
            policy: random.policies[vectorCase.policy]!,
            world: vectorCase.world,
            principal: vectorCase.principal,
            now: vectorCase.now,
        };
        if ((result.createError !== undefined) !== isMissingRequired(setting)) {
            throw new Error(`${vectorCase.name}: gate creation disagrees with the reference model`);
        }
        let rows: readonly Readonly<Record<string, unknown>>[] = [];
        let allowed: readonly Readonly<Record<string, unknown>>[] = [];
        for (const call of result.calls) {
            if (call.call === 'scope') {
                checkScope(vectorCase, setting, call.result as Scope, rows, allowed);
                continue;
            }
            const input = call as Extract<CallInput, { readonly call: 'explain' | 'fromCopies' }>;
            const expected = referenceVerdicts(setting, input.resource, input.rows, input.views);
            const decisions = (call.result as Verdict[]).map(verdict => verdict.decision);
            if (
                !isSameJson(
                    decisions,
                    expected.map(verdict => verdict.decision)
                )
            ) {
                throw new Error(`${vectorCase.name}: the gate disagrees with the reference model`);
            }
            // A row is allowed when every view requested is
            ({ rows } = input);
            allowed = input.rows.filter((_row, index) =>
                (call.result as Verdict[])
                    .slice(index * input.views.length, (index + 1) * input.views.length)
                    .every(verdict => verdict.decision === 'allow')
            );
        }
        computed.push(result);
    }
    const lab = scopeLabCases();
    for (const [id, document] of Object.entries(lab.policies)) {
        compiled[id] = definePolicy(document, { code: implementationsOf(scopeLabCodeMap) });
    }
    for (const { rows, ...vectorCase } of lab.cases) {
        const policy = compiled[vectorCase.policy]!;
        const result = await runCase(policy, vectorCase);
        for (const call of result.calls) {
            if (call.error !== undefined) {
                continue;
            }
            const scope = call.result as Scope;
            const { visible } = await createGate(policy, {
                now: vectorCase.now,
                principal: vectorCase.principal as never,
                sources: memorySources(policy, vectorCase.world).sources,
                audit: () => {},
            }).filter('item', rows, { views: scope.views as [string, ...string[]] });
            checkScope(
                vectorCase,
                { policy: lab.policies[vectorCase.policy]! },
                scope,
                rows,
                visible
            );
        }
        computed.push(result);
    }
    return {
        specVersion,
        policies: { ...policies, ...random.policies, ...lab.policies },
        code: {
            ...codeRules,
            ...Object.fromEntries(Object.keys(lab.policies).map(id => [id, scopeLabCodeMap])),
        },
        invalidPolicies: invalidPolicies.map(({ name, policy, code, kind, path }) => {
            try {
                definePolicy(policy, { code: implementationsOf(code) });
            } catch (error) {
                if (
                    error instanceof LamassuPolicyError &&
                    error.kind === kind &&
                    error.path === path
                ) {
                    return { name, policy, ...(code && { code }), error: { kind, path } };
                }
                throw error;
            }
            throw new Error(`${name}: the policy was accepted`);
        }),
        descriptions: Object.entries(compiled).map(([id, policy]) => ({
            policy: id,
            description: toJson(describePolicy(policy)),
        })),
        cases: computed,
    };
};
