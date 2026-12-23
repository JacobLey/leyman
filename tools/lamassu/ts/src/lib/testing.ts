import type { PolicyTypes } from '#internal/lib/builder.js';
import type { RowFactDocument } from '#internal/lib/document.js';
import type { LoaderContext } from '#internal/lib/gate.js';
import type { CandidateRequest, PageOrder } from '#internal/lib/paging.js';
import type {
    CandidateFetcher,
    Gate,
    GateOptions,
    OrderOf,
    Policy,
    RowFactLoader,
    UntypedPolicy,
} from '#internal/lib/policy.js';
import type { Principal } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import type { Key } from '#internal/lib/verdict.js';
import { byCodeUnit } from '#internal/lib/document.js';
import { LamassuError, LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';
import { own } from '#internal/lib/own.js';
import {
    columnsIdOfPolicy,
    createGate,
    rowFactAnswers,
    rowFactValue,
} from '#internal/lib/policy.js';

type Row = Readonly<Record<string, unknown>>;
type AnyGate = Gate<UntypedPolicy>;
type ResourceName<T extends PolicyTypes> = string & keyof T['resources'];
type ViewName<T extends PolicyTypes, R extends ResourceName<T>> = string &
    keyof T['resources'][R]['views'];
type RowOf<T extends PolicyTypes, R extends ResourceName<T>> = T['resources'][R]['input'];

/**
 * A check of the test kit that found the code under test wrong. `failures` says where, one line each.
 */
export class LamassuCheckError extends LamassuError {
    public readonly failures: readonly string[];
    public constructor(check: string, failures: readonly string[]) {
        super([`${check}:`, ...failures.map(failure => `  ${failure}`)].join('\n'));
        this.name = 'LamassuCheckError';
        this.failures = failures;
    }
}

/**
 * Throws when a check found anything.
 *
 * @param check - what was checked, for the message
 * @param failures - one line per failure
 * @throws {LamassuCheckError} when there is a failure
 */
const report = (check: string, failures: readonly string[]): void => {
    if (failures.length > 0) {
        throw new LamassuCheckError(check, failures);
    }
};

/**
 * Reads a resource of a policy, for the checks that need its key or facts.
 *
 * @param policy - the policy to read the resource from
 * @param resource - the resource's name
 * @returns the resource's document
 * @throws {LamassuUsageError} when the policy has no such resource
 */
const resourceOf = (
    policy: Policy<PolicyTypes>,
    resource: string
): Policy['document']['resources'][string] => {
    const found = own(policy.document.resources, resource) as
        | Policy['document']['resources'][string]
        | undefined;
    if (found === undefined) {
        throw new LamassuUsageError(`The policy has no resource ${JSON.stringify(resource)}`);
    }
    return found;
};

const defaultBatchSize = 50;

/**
 * Names rows by some of their columns (their key, or a fact's): by the id the gate tells them apart by, so a `bigint`
 * and the number it holds name one row, written as the values alone (`1,"a"`) for messages and reports.
 *
 * @param policy - the policy, for the columns' types
 * @param resource - the rows' resource
 * @param columns - the columns that name a row
 * @returns the name of a row, or of a key holding those columns
 */
const idsOf =
    (policy: Policy<PolicyTypes>, resource: string, columns: readonly string[]) =>
    (row: Row): string => {
        const id = columnsIdOfPolicy(policy, resource, columns, row);
        if (id === undefined) {
            throw new LamassuUsageError(
                `A row or key of ${resource} doesn't hold values of the types of ${columns.join(', ')}`
            );
        }
        // The id is a JSON array of scalars: without its brackets, still one name per key
        return id.slice(1, -1);
    };

/**
 * Whether an ordered walk reaches one position before another (SPEC.md section 7.7).
 *
 * @param order - the page's order, then the key's columns ascending
 * @param a - a position, its values as rules read them
 * @param b - the position of another row
 * @returns whether `a` comes first
 */
const isBefore = (order: readonly PageOrder[], a: Row, b: Row): boolean => {
    // Two rows differ in their keys at least
    const { column, direction, nulls } = order.find(entry => a[entry.column] !== b[entry.column])!;
    const [x, y] = [a[column], b[column]];
    if (x === null || y === null) {
        // A null comes first or last whatever the direction
        return (x === null) === (nulls === 'first');
    }
    // Numbers by value, strings by code unit, and false before true
    const isLess = typeof x === 'string' ? byCodeUnit(x, y as string) < 0 : Number(x) < Number(y);
    return isLess === (direction === 'asc');
};

/**
 * Checks a candidate fetcher against the gate (SPEC.md section 7.7). `gate.page` walks it to its end, so it may return
 * rows or `{ keys }`. Every row of `rows` the gate allows must be among what it returns, each candidate once, and in the
 * page's `order` when there is one. When the scope is exact, unless `isExact` is `false`, it must return no other.
 *
 * `rows` is every row of the resource, as the database the fetcher reads holds them.
 *
 * @template T - the policy's types
 * @template R - the resource
 * @template Req - the views to check
 * @template O - the page's order, `readonly []` for none
 * @param options - what to check
 * @param options.policy - the policy, for the resource's key
 * @param options.gate - a gate for the principal to check for
 * @param options.resource - the resource's name
 * @param options.views - the views to check, as `filter` takes them
 * @param options.rows - every row of the resource
 * @param options.fetch - the fetcher
 * @param options.order - the order to ask the fetcher for, as `page` takes it
 * @param options.batchSize - how many candidates to ask for at a time, 50 by default
 * @param options.isExact - `false` for a fetcher that may return more than an exact scope, such as one ignoring it
 * @returns how many candidates the fetcher returned, how many rows the gate allows, and whether the scope was exact
 * @rejects {LamassuCheckError} for a row the fetcher missed, a row it returned that an exact scope rules out, a
 * candidate returned twice or out of order, an answer `page` refuses, or a fetcher that never ends
 */
export const checkCandidates = async <
    T extends PolicyTypes,
    R extends ResourceName<T>,
    const Req extends ViewName<T, R>,
    const O extends readonly OrderOf<T, R, Req>[] = readonly [],
>(options: {
    readonly policy: Policy<T>;
    readonly gate: Gate<T>;
    readonly resource: R;
    readonly views: readonly [Req, ...Req[]];
    readonly rows: readonly RowOf<T, R>[];
    readonly fetch: CandidateFetcher<T, R, RowOf<T, R>, O>;
    readonly order?: O;
    readonly batchSize?: number;
    readonly isExact?: boolean;
}): Promise<{ readonly candidates: number; readonly allowed: number; readonly exact: boolean }> => {
    const { policy, resource, views, batchSize = defaultBatchSize } = options;
    const gate = options.gate as unknown as AnyGate;
    const rows = options.rows as readonly Row[];
    const fetch = options.fetch as unknown as (request: CandidateRequest) => Promise<unknown>;
    const order = (options.order ?? []) as readonly PageOrder[];
    const { key } = resourceOf(policy, resource);
    const idOf = idsOf(policy, resource, key);
    const check = `The candidate fetcher of ${resource} disagrees with the gate`;
    const fullOrder: readonly PageOrder[] = [
        ...order,
        ...key.map(column => ({ column, direction: 'asc' as const })),
    ];
    const columns = fullOrder.map(entry => entry.column);
    const fetched = new Set<string>();
    let last: { readonly id: string; readonly position: Row } | null = null;
    /**
     * Notes one candidate.
     *
     * @param candidate - a row or key, whose key and order columns are valid
     * @throws {LamassuCheckError} when it came before, or belongs before the last one
     */
    const note = (candidate: Row): void => {
        const id = idOf(candidate);
        if (fetched.has(id)) {
            throw new LamassuCheckError(check, [`returned ${id} twice`]);
        }
        const values = JSON.parse(
            `[${idsOf(policy, resource, columns)(candidate)}]`
        ) as readonly unknown[];
        const position = Object.fromEntries(
            columns.map((column, index) => [column, values[index]])
        );
        // Without an order the fetcher's own is its business
        if (last !== null && order.length > 0 && !isBefore(fullOrder, last.position, position)) {
            throw new LamassuCheckError(check, [
                `returned ${id} after ${last.id}, which the order asked for puts the other way round`,
            ]);
        }
        fetched.add(id);
        last = { id, position };
    };
    const scope = await gate.scope(resource, { views });
    let isEnded: boolean;
    try {
        const { nextCursor } = await gate.page(resource, {
            views,
            batchSize,
            order: order as readonly never[],
            cursor: 'unsafePlain',
            // One page, which no number of visible rows ends before the candidates do
            limit: rows.length + 1,
            // No table holds more batches than rows fill, so a fetcher still going after that never ends
            maxFetches: Math.floor(rows.length / batchSize) + 1,
            fetch: async request => {
                const answer = await fetch(request);
                const candidates = own(answer, 'keys') ?? answer;
                // `page` refuses an answer of another shape, or a candidate that isn't valid, once it has it
                if (Array.isArray(candidates) && candidates.length <= batchSize) {
                    for (const candidate of candidates as readonly unknown[]) {
                        if (
                            columnsIdOfPolicy(policy, resource, columns, candidate as Row) !==
                            undefined
                        ) {
                            note(candidate as Row);
                        }
                    }
                }
                return answer as readonly never[];
            },
        });
        isEnded = nextCursor === null;
    } catch (error) {
        if (error instanceof LamassuLoaderError && error.loader === `${resource} fetch`) {
            throw new LamassuCheckError(check, [error.message]);
        }
        throw error;
    }
    if (!isEnded) {
        throw new LamassuCheckError(check, [
            `returned more batches of ${batchSize} than ${rows.length} rows fill`,
        ]);
    }
    const { visible } = await gate.filter(resource, rows, { views });
    const allowed = new Set(visible.map(row => idOf(row as Row)));
    const isExact = scope.exact && options.isExact !== false;
    report(check, [
        ...[...allowed]
            .filter(id => !fetched.has(id))
            .map(id => `missed ${id}, which the gate allows`),
        ...[...fetched]
            .filter(id => isExact && !allowed.has(id))
            .map(id => `returned ${id}, which the exact scope rules out`),
    ]);
    return { candidates: fetched.size, allowed: allowed.size, exact: scope.exact };
};

/**
 * Checks a count function for an exact scope (`countExact`'s) against the gate: it counts the rows of `rows` the gate
 * allows.
 *
 * @template T - the policy's types
 * @template R - the resource
 * @param options - what to check
 * @param options.gate - a gate for the principal to check for
 * @param options.resource - the resource's name
 * @param options.views - the views to check
 * @param options.rows - every row of the resource
 * @param options.count - the count function, given the scope
 * @returns the number of rows the exact count function reported
 * @rejects {LamassuCheckError} when the count differs from the gate's
 * @rejects {LamassuUsageError} when the scope isn't exact
 */
export const checkExactCount = async <T extends PolicyTypes, R extends ResourceName<T>>(options: {
    readonly gate: Gate<T>;
    readonly resource: R;
    readonly views: readonly [ViewName<T, R>, ...ViewName<T, R>[]];
    readonly rows: readonly RowOf<T, R>[];
    readonly count: (scope: Scope) => number | Promise<number>;
}): Promise<number> => {
    const { resource, views, count } = options;
    const gate = options.gate as unknown as AnyGate;
    const counted = await gate.countExact(resource, { views, count });
    const { visible } = await gate.filter(resource, options.rows, { views });
    report(`The exact count of ${resource} disagrees with the gate`, [
        ...(counted === visible.length
            ? []
            : [`counted ${counted}, and the gate allows ${visible.length}`]),
    ]);
    return counted;
};

/**
 * A row of the table a relational fact is read from (SPEC.md, "Relational facts"), in the policy's terms: the fact's
 * key columns, the subject for a `keyAndSubject` fact, and the element of a set or the fields of a record.
 */
export interface RelationRow {
    readonly key: Key;
    readonly subject?: number | string;
    readonly element?: number | string;
    readonly fields?: Readonly<Record<string, unknown>>;
}

/**
 * The value SPEC.md gives a relational fact for one key, from the rows of its relation.
 *
 * @param fact - the relational fact's document, as its resource declares it
 * @param matching - the relation's rows matching the key (and subject)
 * @returns the value, or a failure when a record or boolean matches more than one row: an exact scope reads
 * such a relation as one row (SPEC.md section 12)
 */
const relationValue = (
    fact: RowFactDocument,
    matching: readonly RelationRow[]
): { readonly failure: string } | { readonly value: unknown } => {
    if (typeof fact.type === 'object' || fact.type === 'boolean') {
        if (matching.length > 1) {
            const kind = fact.type === 'boolean' ? 'a boolean' : 'a record';
            return { failure: `${matching.length} rows, where ${kind} fact reads at most one` };
        }
        return fact.type === 'boolean'
            ? { value: matching.length > 0 }
            : { value: matching[0]?.fields ?? null };
    }
    return { value: matching.map(row => row.element) };
};

/**
 * Writes a fact's value so that two values equal to a rule read the same: a set's elements sorted, each once.
 *
 * @param value - a fact's value, as rules read it
 * @returns its text, to compare and to show
 */
const textOf = (value: RuntimeValue): string =>
    JSON.stringify(value, (_field, nested: unknown) =>
        nested instanceof Set
            ? [...(nested as ReadonlySet<number | string>)].toSorted((a, b) =>
                  byCodeUnit(String(a), String(b))
              )
            : nested
    );

/**
 * Checks a relational fact's loader against the rows of its relation: for each key, the loader answers what SPEC.md
 * reads from those rows (a set's elements, the one record, whether a row exists). The rows are the relation's as the
 * test seeded them, written in the policy's terms.
 *
 * @template T - the policy's types
 * @param options - what to check
 * @param options.policy - the policy that declares the fact
 * @param options.resource - the resource the fact is of
 * @param options.fact - the relational fact
 * @param options.load - its loader
 * @param options.relation - every row of its relation
 * @param options.keys - the keys to ask for; those of the relation's rows by default
 * @param options.subject - the subject a `keyAndSubject` fact is matched on
 * @param options.now - the loader's `now`, 0 by default
 * @rejects {LamassuCheckError} for a key whose answer differs, answers that aren't one `{ key, value }` per key, or a
 * record or boolean fact with two rows for one key
 * @rejects {LamassuUsageError} for a fact that isn't relational, or a relation row whose value isn't of its type
 */
export const checkRelation = async <
    T extends PolicyTypes,
    R extends ResourceName<T>,
    F extends string & keyof T['resources'][R]['facts'],
>(options: {
    readonly policy: Policy<T>;
    readonly resource: R;
    readonly fact: F;
    readonly load: RowFactLoader<T, R, F>;
    readonly relation: readonly RelationRow[];
    readonly keys?: readonly Key[];
    readonly subject?: T['subject'] | null;
    readonly now?: number;
}): Promise<void> => {
    const { resource, relation, subject = null, now = 0 } = options;
    const fact = resourceOf(options.policy, resource).facts.find(
        item => item.name === options.fact
    );
    if (fact?.relation === undefined) {
        throw new LamassuUsageError(`${resource}.${options.fact} isn't a relational fact`);
    }
    const id = idsOf(options.policy, resource, fact.key);
    const byId = new Map<string, Key>();
    const requestedKeys = options.keys ?? relation.map(row => row.key);
    for (const key of requestedKeys) {
        byId.set(id(key), Object.fromEntries(fact.key.map(column => [column, own(key, column)])));
    }
    const keys = byId.values().toArray();
    // The keys hold the fact's key columns, read from the caller's keys
    const load = options.load as unknown as (
        keys: readonly Key[],
        context: LoaderContext<T['subject']>
    ) => unknown;
    const check = `The loader of ${resource}.${fact.name} disagrees with its relation`;
    const answers = rowFactAnswers(
        options.policy,
        resource,
        fact.name,
        keys,
        await load(keys, { subject, now }),
        message => new LamassuCheckError(check, [message])
    );
    const failures: string[] = [];
    for (const [index, key] of keys.entries()) {
        const matching = relation.filter(
            row =>
                id(row.key) === id(key) &&
                fact.key.every(column => own(key, column) !== null) &&
                (fact.relation === 'key' || row.subject === subject)
        );
        const expected = relationValue(fact, matching);
        if ('failure' in expected) {
            failures.push(`${id(key)}: ${expected.failure}`);
            continue;
        }
        // Both as rules read them, so a time as a `Date` and as its milliseconds are one value
        const answered = textOf(
            rowFactValue(
                options.policy,
                resource,
                fact.name,
                answers[index],
                message => new LamassuCheckError(check, [`${id(key)}: ${message}`])
            )
        );
        const held = textOf(
            rowFactValue(
                options.policy,
                resource,
                fact.name,
                expected.value,
                message =>
                    new LamassuUsageError(
                        `The relation of ${resource}.${fact.name} holds a value for ${id(key)} that ${message}`
                    )
            )
        );
        if (answered !== held) {
            failures.push(
                `${id(key)}: the loader answered ${answered}, and the relation holds ${held}`
            );
        }
    }
    report(check, failures);
};

/**
 * Compares the gate with a reference model: a function, written apart from the policy, saying whether a row's view
 * should be allowed. Every row and view where the two differ is reported.
 *
 * @template T - the policy's types
 * @template R - the resource
 * @template In - the rows' own type, which the reference model is given
 * @param options - what to compare
 * @param options.policy - the policy, for the resource's key
 * @param options.gate - a gate for the principal the reference model judges for
 * @param options.resource - the resource's name
 * @param options.views - the views to compare, each on its own
 * @param options.rows - the rows to compare on
 * @param options.reference - the reference model
 * @rejects {LamassuCheckError} for each row and view the gate and the model decide differently
 */
export const compareWithReference = async <
    T extends PolicyTypes,
    R extends ResourceName<T>,
    In extends RowOf<T, R> = RowOf<T, R>,
>(options: {
    readonly policy: Policy<T>;
    readonly gate: Gate<T>;
    readonly resource: R;
    readonly views: readonly ViewName<T, R>[];
    readonly rows: readonly In[];
    readonly reference: (row: In, view: ViewName<T, R>) => boolean;
}): Promise<void> => {
    const { resource } = options;
    const gate = options.gate as unknown as AnyGate;
    const rows = options.rows as readonly Row[];
    const { key } = resourceOf(options.policy, resource);
    const idOf = idsOf(options.policy, resource, key);
    const failures: string[] = [];
    for (const view of options.views) {
        const { visible } = await gate.filter(resource, rows, { views: [view] });
        const allowed = new Set(visible.map(row => idOf(row as Row)));
        for (const row of rows) {
            const isAllowed = allowed.has(idOf(row));
            if (isAllowed !== options.reference(row as In, view)) {
                failures.push(
                    `${idOf(row)} ${view}: the gate ${isAllowed ? 'allows' : 'denies'} it, the reference doesn't`
                );
            }
        }
    }
    report(`The gate disagrees with the reference model of ${resource}`, failures);
};

const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;

/**
 * Writes who can see what: a Markdown table with a row per row of `rows` and a column per principal, each cell the
 * views granted (or `-`). Deterministic, so a committed copy shows every change of access in review.
 *
 * @template T - the policy's types
 * @template R - the resource
 * @param options - what to report
 * @param options.policy - the policy whose gates are compared
 * @param options.gateOptions - everything a gate needs but the principal
 * @param options.principals - the principals, by the label of their column
 * @param options.resource - the resource's name
 * @param options.views - the views to report, in the order to list them
 * @param options.rows - the rows to report on
 * @returns the table
 */
export const accessReport = async <T extends PolicyTypes, R extends ResourceName<T>>(options: {
    readonly policy: Policy<T>;
    readonly gateOptions: Omit<GateOptions<T>, 'principal'>;
    readonly principals: Readonly<Record<string, GateOptions<T>['principal']>>;
    readonly resource: R;
    readonly views: readonly ViewName<T, R>[];
    readonly rows: readonly RowOf<T, R>[];
}): Promise<string> => {
    const { resource, views } = options;
    const rows = options.rows as readonly Row[];
    const { key } = resourceOf(options.policy, resource);
    const idOf = idsOf(options.policy, resource, key);
    const labels = Object.keys(options.principals);
    const granted = new Map<string, string[]>(rows.map(row => [idOf(row), labels.map(() => '')]));
    for (const [column, label] of labels.entries()) {
        const gate = createGate(options.policy, {
            ...options.gateOptions,
            principal: options.principals[label]!,
        }) as unknown as AnyGate;
        for (const view of views) {
            const { visible } = await gate.filter(resource, rows, { views: [view] });
            for (const row of visible) {
                const cells = granted.get(idOf(row))!;
                const current = cells[column]!;
                cells[column] = current === '' ? view : `${current}, ${view}`;
            }
        }
    }
    return [
        line([key.join(', '), ...labels]),
        line(['---', ...labels.map(() => '---')]),
        ...[...granted].map(([id, cells]) =>
            line([id, ...cells.map(cell => (cell === '' ? '-' : cell))])
        ),
    ].join('\n');
};

/**
 * Checks that one view implies another (body ⇒ envelope, say): every row allowed `from` is allowed `to`.
 *
 * @template T - the policy's types
 * @template R - the resource
 * @param options - what to check
 * @param options.policy - the policy, for the resource's key
 * @param options.gate - a gate for the principal to check for
 * @param options.resource - the resource's name
 * @param options.rows - the rows to check on
 * @param options.from - the view that implies
 * @param options.to - the view implied
 * @rejects {LamassuCheckError} for each row allowed `from` but not `to`
 */
export const checkImplies = async <T extends PolicyTypes, R extends ResourceName<T>>(options: {
    readonly policy: Policy<T>;
    readonly gate: Gate<T>;
    readonly resource: R;
    readonly rows: readonly RowOf<T, R>[];
    readonly from: ViewName<T, R>;
    readonly to: ViewName<T, R>;
}): Promise<void> => {
    const { resource, from, to } = options;
    const gate = options.gate as unknown as AnyGate;
    const rows = options.rows as readonly Row[];
    const { key } = resourceOf(options.policy, resource);
    const idOf = idsOf(options.policy, resource, key);
    const [allowedFrom, allowedTo] = await Promise.all(
        [from, to].map(async view => {
            const { visible } = await gate.filter(resource, rows, { views: [view] });
            return new Set(visible.map(row => idOf(row as Row)));
        })
    );
    report(
        `${resource}.${from} doesn't imply ${resource}.${to}`,
        [...allowedFrom!]
            .filter(id => !allowedTo!.has(id))
            .map(id => `${id} is allowed ${from} but not ${to}`)
    );
};

/**
 * Names every view of a policy as a principal's scope does.
 *
 * @param policy - the policy whose views to name
 * @returns `resource.view` for each view
 */
export const viewIdsOf = (policy: Policy<PolicyTypes>): `${string}.${string}`[] =>
    Object.entries(policy.document.resources).flatMap(([resource, document]) =>
        Object.keys(document.views).map(view => `${resource}.${view}` as const)
    );

/**
 * Checks that a view's `boundary` rules cover its allow rules for a subject: a service acting about the subject sees every
 * row the subject sees.
 *
 * @template T - the policy's types
 * @template R - the resource
 * @param options - what to check
 * @param options.policy - the policy whose boundary and allow rules are compared
 * @param options.gateOptions - everything a gate needs but the principal
 * @param options.subject - the subject the service acts about, whose own rights are the baseline
 * @param options.resource - the resource's name
 * @param options.view - the view whose rules are compared
 * @param options.rows - the rows to check on
 * @rejects {LamassuCheckError} for each row the subject sees and the service doesn't
 */
export const checkBoundaryCoversAllow = async <
    T extends PolicyTypes,
    R extends ResourceName<T>,
>(options: {
    readonly policy: Policy<T>;
    readonly gateOptions: Omit<GateOptions<T>, 'principal'>;
    readonly subject: T['subject'];
    readonly resource: R;
    readonly view: ViewName<T, R>;
    readonly rows: readonly RowOf<T, R>[];
}): Promise<void> => {
    const { policy, resource, view, subject } = options;
    const rows = options.rows as readonly Row[];
    const { key } = resourceOf(policy, resource);
    const idOf = idsOf(policy, resource, key);
    const seen = async (principal: Principal): Promise<Set<string>> => {
        const gate = createGate(policy, {
            ...options.gateOptions,
            principal,
        } as GateOptions<T>) as unknown as AnyGate;
        const { visible } = await gate.filter(resource, rows, { views: [view] });
        return new Set(visible.map(row => idOf(row as Row)));
    };
    const ownRights = await seen({ kind: 'user', id: subject });
    const boundary = await seen({
        kind: 'service',
        name: 'lamassu-check',
        about: subject,
        // Every view, so a rule reading another resource's view through `visible` isn't cut off by the scope
        scope: viewIdsOf(policy),
    });
    report(
        `The boundary rules of ${resource}.${view} don't cover its allow rules for ${JSON.stringify(subject)}`,
        [...ownRights]
            .filter(id => !boundary.has(id))
            .map(id => `${id} is allowed, and not boundary`)
    );
};
