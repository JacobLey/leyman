import type {
    CompiledOp,
    CompiledPolicy,
    CompiledResource,
    CompiledRuleSet,
    CompiledView,
    CompiledWrites,
} from '#internal/lib/analyze.js';
import type { Pair, Prepared, Row } from '#internal/lib/prepared.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import type { DecidedBy, Key, Verdict } from '#internal/lib/verdict.js';
import { byCodeUnit } from '#internal/lib/document.js';
import { LamassuApplyError, LamassuUsageError } from '#internal/lib/errors.js';
import { own } from '#internal/lib/own.js';
import { pick, shapeRow } from '#internal/lib/prepared.js';
import { checkValue } from '#internal/lib/types.js';

/**
 * A check that denied a write (SPEC.md, "Writes"): which one, and its verdict as a view's would read.
 *
 * `check` names it: `target` (the target view, on the row as it is), `create`, `update` or `delete` (the op's rule
 * set), `group:<name>`, `transition:<name>`, `leave:<name>` and `enter:<name>` (a group's rules), `reference:<column>`
 * (the rule set of a column that references another row), `after:<view>` (the view the writer must still read), or
 * `view:<view>` (a view the caller asked to get back).
 */
export interface WriteVerdict {
    readonly resource: string;
    readonly key: Key;
    readonly op: string;
    readonly check: string;
    readonly decision: 'deny';
    /**
     * As a view's, or `no-transition`: the transition table has no entry from the value as it is to the new one.
     */
    readonly decidedBy: DecidedBy | { readonly kind: 'no-transition' };
    readonly definite: boolean;
    readonly tier: number;
    readonly rules: Verdict['rules'];
    readonly reasons: Verdict['reasons'];
}

declare const approved: unique symbol;

/**
 * What the gate approved: the op, and the key of each row it writes. The gate holds the rows it decided on; `apply`
 * writes exactly those.
 *
 * @template After - what `apply` returns for the rows written
 * @template Written - a row as the applier is given it
 */
export interface Approval<After = unknown, Written extends Row = Row> {
    readonly [approved]?: { readonly after: After; readonly written: Written };
    readonly resource: string;
    /**
     * `create`, `delete` or the update's name; for an upsert, the one it took.
     */
    readonly op: string;
    readonly kind: 'create' | 'delete' | 'update';
    readonly keys: readonly Key[];
}

/**
 * What an applier is asked to write, one entry per row, in order. `row` is a new row with every column; `set` holds
 * only the columns an update changes; `before` is the row as the gate decided on it, for a write conditioned on it.
 *
 * The applier's contract (SPEC.md section 14.3), which the gate can't check:
 *
 * - a create only inserts, and returns `null` for a key that is taken, never updating that row: a create is decided on
 *   the new row alone, so the key may hold a row the writer can't see;
 * - an update's `set` may be empty (a patch of the values the row holds): write nothing, and return the row as it is,
 *   or `null` when it is no longer as `before`;
 * - a `null` leaves the rows before it written: on `conflict`, roll back the transaction, so an all-or-nothing approval
 *   writes all or none.
 *
 * @template Written - a row of the resource
 */
export type ApplierInput<Written extends Row = Row> =
    | {
          readonly kind: 'create';
          readonly resource: string;
          readonly op: string;
          readonly rows: readonly { readonly key: Key; readonly row: Written }[];
      }
    | {
          readonly kind: 'delete';
          readonly resource: string;
          readonly op: string;
          readonly rows: readonly { readonly key: Key; readonly before: Written }[];
      }
    | {
          readonly kind: 'update';
          readonly resource: string;
          readonly op: string;
          readonly rows: readonly {
              readonly key: Key;
              readonly set: Partial<Written>;
              readonly before: Written;
          }[];
      };

/**
 * The app's write: it writes the rows and returns each as written (a delete, as it was), or `null` for a row it found
 * changed or gone, in order. What it returns is checked, never trusted.
 *
 * @template Written - a row as the applier is given it
 */
export type Applier<Written extends Row = Row> = (write: ApplierInput<Written>) => unknown;

/**
 * A request's row or patch that can't be written: a column that isn't the op's, a value of the wrong type, or a new
 * row missing a column.
 */
export interface Invalid {
    readonly outcome: 'invalid';
    readonly column: string;
    readonly message: string;
}

/**
 * What `authorize` decided.
 *
 * @template After - what `apply` returns for the row written
 * @template Written - a row as the applier is given it
 */
export type Authorized<After = unknown, Written extends Row = Row> =
    | Invalid
    | { readonly outcome: 'approved'; readonly approval: Approval<After, Written> }
    | { readonly outcome: 'forbidden'; readonly verdicts: readonly WriteVerdict[] }
    | { readonly outcome: 'not-found' };

/**
 * What `authorizeMany` decided. `index` is the row at fault, `null` for the patch.
 *
 * @template After - what `apply` returns for each row written
 * @template Written - a row as the applier is given it
 */
export type AuthorizedMany<After = unknown, Written extends Row = Row> =
    | {
          readonly outcome: 'approved';
          readonly approval: Approval<readonly After[], Written>;
          readonly deniedCount: number;
      }
    | { readonly outcome: 'forbidden'; readonly verdicts: readonly WriteVerdict[] }
    | { readonly outcome: 'not-found' }
    | (Invalid & { readonly index: number | null });

/**
 * What `apply` did: `ok` with each row the caller asked to get back (`null` without views, and for a delete), or
 * `conflict` when the applier found a row changed or gone.
 *
 * @template After - what it returns for the rows written
 */
export type Applied<After = unknown> =
    | { readonly outcome: 'conflict' }
    | { readonly outcome: 'ok'; readonly after: After };

/**
 * One evaluation, which may decide several batches of pairs: its code rules are audited once, at `finish`.
 */
export interface WriteEvaluation {
    /**
     * Decides each pair, playing the rules a write plays for the principal.
     */
    readonly decide: (
        resource: CompiledResource,
        pairs: readonly Pair[]
    ) => Promise<readonly Verdict[]>;
    readonly finish: () => Promise<void>;
}

/**
 * What writes need of their gate.
 */
export interface WriteEngine {
    readonly policy: CompiledPolicy;
    /**
     * Rejects once the gate is spent, or when its creation audit failed.
     */
    readonly ready: () => Promise<void>;
    /**
     * Marks the gate spent, rejecting when it already is; then as `ready`.
     */
    readonly spend: () => Promise<void>;
    readonly prepare: (
        resource: CompiledResource,
        row: unknown,
        columns: ReadonlySet<string>,
        fail: (column: string, message: string) => Error
    ) => Prepared;
    /**
     * Loads rows by key, checking every column against its type.
     */
    readonly loadRows: (
        resource: CompiledResource,
        keys: readonly Prepared[]
    ) => Promise<readonly (Prepared | null)[]>;
    readonly checkKey: (resource: CompiledResource, key: unknown) => Prepared;
    readonly evaluation: () => WriteEvaluation;
}

const freeze = <T extends object>(value: T): T => Object.freeze(value);

const isRecord = (value: unknown): value is Row =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value);

/**
 * A request's value that can't be written, thrown while checking the request and returned as `invalid`.
 */
class InvalidValueError extends Error {
    public readonly column: string;
    /**
     * The row of a batch at fault, `null` for the patch or a single row.
     */
    public readonly index: number | null;
    public constructor(
        message: string,
        options: ErrorOptions & { readonly column: string; readonly index?: number | null }
    ) {
        super(message, options);
        this.name = 'InvalidValueError';
        this.column = options.column;
        this.index = options.index ?? null;
    }
}

const invalidOf = (error: unknown): Invalid & { readonly index: number | null } => {
    if (!(error instanceof InvalidValueError)) {
        throw error;
    }
    return freeze({
        outcome: 'invalid',
        column: error.column,
        message: error.message,
        index: error.index,
    });
};

/**
 * Whether two values rules read are the same: sets by their elements, anything else by `===`.
 *
 * @param a - a column's value as one row holds it
 * @param b - the same column's value as another holds it
 * @returns whether they're equal
 */
const isSame = (a: RuntimeValue | undefined, b: RuntimeValue | undefined): boolean =>
    a instanceof Set && b instanceof Set
        ? a.size === b.size && a.values().every(element => b.has(element))
        : a === b;

/**
 * Every column of a resource, in code-unit order: a write checks a row whole, and reports the first column at fault in
 * this order, whatever order the policy declared them in.
 *
 * @param resource - the resource written
 * @returns its columns, sorted
 */
export const allColumns = (resource: CompiledResource): ReadonlySet<string> =>
    new Set(resource.columns.keys().toArray().toSorted(byCodeUnit));

/**
 * A check of a rule set on a row. The rule set is compiled as a view, so the gate decides it as it does a view: its id
 * is the op's, which a scope lists, and its name the check's.
 *
 * @param resource - the resource written
 * @param op - the op the rule set decides
 * @param check - the check's name, which its verdict carries
 * @param row - the row it decides on
 * @param set - the allow and deny rules to decide
 * @returns the check, with the rule set as a view
 */
const ruleStep = (
    resource: CompiledResource,
    op: CompiledOp,
    check: string,
    row: Prepared,
    set: CompiledRuleSet
): Step => ({
    check,
    row,
    view: {
        resource: resource.name,
        name: check,
        id: op.id,
        columns: [],
        allow: set.allow,
        deny: set.deny,
        boundary: [],
    },
});

const writeVerdict = (verdict: Verdict, op: CompiledOp, check: string): WriteVerdict =>
    freeze({
        check,
        resource: verdict.resource,
        key: verdict.key,
        op: op.name,
        decision: 'deny',
        decidedBy: verdict.decidedBy,
        definite: verdict.definite,
        tier: verdict.tier,
        rules: verdict.rules,
        reasons: verdict.reasons,
    });

const kindOf = (op: CompiledOp): Approval['kind'] =>
    op.name === 'create' || op.name === 'delete' ? op.name : 'update';

/**
 * One step of a write's checks: a pair to decide, or a verdict known without deciding (a transition the table lacks).
 */
type Step =
    | { readonly check: string; readonly row: Prepared; readonly view: CompiledView }
    | { readonly fixed: WriteVerdict };

/**
 * The views a caller asks to get back.
 */
interface ResultViews {
    readonly required: readonly CompiledView[];
    readonly optional: readonly CompiledView[];
}

/**
 * The checks of one row of a write, and the views the caller asked to get back.
 */
interface Plan {
    readonly steps: readonly Step[];
    readonly optional: readonly CompiledView[];
    /**
     * The row as the write leaves it, which later checks and the views returned read; `null` for a delete.
     */
    readonly after: Prepared | null;
}

/**
 * A row of an approval: what the gate decided on, and what the caller gets back.
 */
interface Entry {
    readonly key: Key;
    readonly before: Prepared | null;
    readonly after: Prepared | null;
    /**
     * For an update, the columns it changes.
     */
    readonly set: Row | null;
    readonly output: Row | null;
}

/**
 * How a row of a write was decided: not found (with the target view's verdict when the row exists but isn't a target),
 * or the checks that denied it, and its entry.
 */
type RowDecision =
    | { readonly found: false; readonly target: WriteVerdict | null }
    | {
          readonly found: true;
          readonly denied: readonly WriteVerdict[];
          readonly entry: Entry;
      };

/**
 * A request, checked: its op, the rows it writes (new rows, or keys), the patch of an update and the views returned.
 */
interface Parsed {
    readonly op: CompiledOp;
    readonly kind: Approval['kind'];
    readonly targets: readonly Prepared[];
    readonly patch: Row;
    readonly views: ResultViews;
}

/**
 * Checks a request has only the fields its op takes, so none is silently ignored.
 *
 * @param request - the request as handed in
 * @param op - its op, for the error
 * @param fields - the fields it may have, in code-unit order
 * @throws {LamassuUsageError} naming the first other field, in code-unit order
 */
const onlyFields = (request: Row, op: string, fields: readonly string[]): void => {
    const extra = Object.keys(request)
        .toSorted(byCodeUnit)
        .find(field => !fields.includes(field));
    if (extra !== undefined) {
        throw new LamassuUsageError(
            `A ${op} request takes ${fields.join(', ')}, not ${JSON.stringify(extra)}`
        );
    }
};

const requestOf = (request: unknown, call: string): Row => {
    if (!isRecord(request)) {
        throw new LamassuUsageError(`${call} needs a request: { op, ... }`);
    }
    return request;
};

const opOf = (resource: CompiledResource, writes: CompiledWrites, name: unknown): CompiledOp => {
    const op = typeof name === 'string' ? writes.ops.get(name) : undefined;
    if (op === undefined) {
        const names = [...writes.ops.keys(), ...(writes.upsert === null ? [] : ['upsert'])];
        throw new LamassuUsageError(
            `${resource.name} has no write op ${JSON.stringify(name)} (it has ${names.join(', ')})`
        );
    }
    return op;
};

/**
 * Reads the views a caller asks to get back: `views`, each of which the written row must be allowed, possibly none
 * (then nothing is returned), and `optional` ones, reported as granted or not.
 *
 * @param resource - the resource written
 * @param request - the request as handed in
 * @returns the required and optional views, compiled
 * @throws {LamassuUsageError} for a list or view that isn't valid
 */
const resultViews = (resource: CompiledResource, request: Row): ResultViews => {
    const required = own(request, 'views');
    if (!isList(required)) {
        throw new LamassuUsageError(
            'A write needs views: the views of the written row to get back, [] for none'
        );
    }
    const optional = own(request, 'optional') ?? [];
    if (!isList(optional)) {
        throw new LamassuUsageError('optional must be an array of view names');
    }
    if (required.length === 0 && optional.length > 0) {
        throw new LamassuUsageError(
            'optional views need a required view: with none, no row is returned'
        );
    }
    const names = [...required, ...optional];
    const duplicate = names.find((name, index) => names.indexOf(name) !== index);
    if (duplicate !== undefined) {
        throw new LamassuUsageError(`View ${JSON.stringify(duplicate)} is asked for twice`);
    }
    const viewOf = (name: unknown): CompiledView => {
        const view = typeof name === 'string' ? resource.views.get(name) : undefined;
        if (view === undefined) {
            throw new LamassuUsageError(`${resource.name} has no view ${JSON.stringify(name)}`);
        }
        return view;
    };
    return {
        required: required.map(name => viewOf(name)),
        optional: optional.map(name => viewOf(name)),
    };
};

/**
 * Checks a patch: each column one the op writes, each value of its type, in code-unit order of the columns.
 *
 * @param resource - the resource written
 * @param op - the update
 * @param patch - the patch as handed in
 * @returns the checked values as handed in, by column, frozen
 * @throws {InvalidValueError} for a column the op doesn't write, or a value of the wrong type
 */
const checkPatch = (resource: CompiledResource, op: CompiledOp, patch: unknown): Row => {
    if (!isRecord(patch)) {
        throw new LamassuUsageError('patch must be an object: the columns to change');
    }
    const checked: Record<string, unknown> = {};
    for (const column of Object.keys(patch).toSorted(byCodeUnit)) {
        const type = resource.columns.get(column);
        if (type === undefined) {
            throw new InvalidValueError(`isn't a column of ${resource.name}`, { column });
        }
        if (!op.columns.has(column)) {
            throw new InvalidValueError(
                `isn't one ${op.id} writes (${[...op.columns].join(', ')})`,
                {
                    column,
                }
            );
        }
        checked[column] = checkValue(type, patch[column], message => {
            throw new InvalidValueError(message, { column });
        }).raw;
    }
    return freeze(checked);
};

/**
 * The checks every write leaving a row ends with: the view the writer must still read, then the views asked for.
 *
 * @param op - the op written
 * @param after - the row as the write leaves it
 * @param required - the views asked for
 * @returns the checks, in order
 */
const afterSteps = (op: CompiledOp, after: Prepared, required: readonly CompiledView[]): Step[] => [
    ...(op.after !== null && 'keepsVisible' in op.after
        ? [
              {
                  check: `after:${op.after.keepsVisible.name}`,
                  row: after,
                  view: op.after.keepsVisible,
              },
          ]
        : []),
    ...required.map(view => ({ view, check: `view:${view.name}`, row: after })),
];

/**
 * The reference checks of a write: each column written that references a row, in name order. A null reference points
 * at no row, so there is nothing to check.
 *
 * @param resource - the resource written
 * @param writes - how the resource is written
 * @param op - the op written
 * @param after - the row as the write leaves it
 * @param isWritten - whether the write sets a column (every column for a create, those changed for an update)
 * @returns the checks, in order
 */
const referenceSteps = (
    resource: CompiledResource,
    writes: CompiledWrites,
    op: CompiledOp,
    after: Prepared,
    isWritten: (column: string) => boolean
): Step[] =>
    writes.references
        .entries()
        .filter(([column]) => isWritten(column) && after.values[column] !== null)
        .map(([column, set]) => ruleStep(resource, op, `reference:${column}`, after, set))
        .toArray();

const createPlan = (
    resource: CompiledResource,
    writes: CompiledWrites,
    row: Prepared,
    views: ResultViews
): Plan => {
    const op = writes.ops.get('create')!;
    return {
        steps: [
            ruleStep(resource, op, 'create', row, writes.create),
            ...referenceSteps(resource, writes, op, row, () => true),
            ...afterSteps(op, row, views.required),
        ],
        optional: views.optional,
        after: row,
    };
};

/**
 * Plans an update's checks: its rule set, then each group it changes in name order, each reference it changes, the
 * view the writer must still read, and the views asked for (SPEC.md, "Writes"). The rules that see the change read the
 * row as it is, and `after` the row as the update leaves it; enter rules and references read the row as it is left.
 *
 * @param resource - the resource written
 * @param writes - how the resource is written
 * @param op - the update op written
 * @param before - the row as it is
 * @param after - the row as the update leaves it
 * @param views - the views asked for
 * @returns its checks, in order, and the row it leaves
 */
const updatePlan = (
    resource: CompiledResource,
    writes: CompiledWrites,
    op: CompiledOp,
    before: Prepared,
    after: Prepared,
    views: ResultViews
): Plan => {
    const change: Prepared = { ...before, after: after.values };
    const isChanged = (column: string): boolean =>
        !isSame(before.values[column], after.values[column]);
    const steps: Step[] = [ruleStep(resource, op, 'update', change, writes.update)];
    for (const group of op.groups) {
        if (group.columns.every(column => !isChanged(column))) {
            continue;
        }
        if (group.kind === 'rules') {
            steps.push(ruleStep(resource, op, `group:${group.name}`, change, group.rules));
        } else if (group.kind === 'move') {
            steps.push(
                ruleStep(resource, op, `leave:${group.name}`, change, group.leave),
                ruleStep(resource, op, `enter:${group.name}`, after, group.enter)
            );
        } else {
            const [column] = group.columns;
            const set = group.pairs.get(
                JSON.stringify([before.values[column], after.values[column]])
            );
            const check = `transition:${group.name}`;
            steps.push(
                set === undefined
                    ? {
                          fixed: freeze({
                              check,
                              resource: resource.name,
                              key: before.key,
                              op: op.name,
                              decision: 'deny',
                              decidedBy: freeze({ kind: 'no-transition' as const }),
                              definite: true,
                              tier: 0,
                              rules: freeze([]),
                              reasons: freeze([]),
                          }),
                      }
                    : ruleStep(resource, op, check, change, set)
            );
        }
    }
    return {
        steps: [
            ...steps,
            ...referenceSteps(resource, writes, op, after, isChanged),
            ...afterSteps(op, after, views.required),
        ],
        optional: views.optional,
        after,
    };
};

const deletePlan = (
    resource: CompiledResource,
    writes: CompiledWrites,
    before: Prepared
): Plan => ({
    steps: [ruleStep(resource, writes.ops.get('delete')!, 'delete', before, writes.delete)],
    optional: [],
    after: null,
});

/**
 * Decides the plans of every row of a write, in one evaluation.
 *
 * @param evaluation - the write's evaluation
 * @param resource - the resource written, with its write tiers
 * @param op - the op written
 * @param plans - one per row
 * @returns per row, the checks that denied it, in order, and the row the caller gets back
 */
const decidePlans = async (
    evaluation: WriteEvaluation,
    resource: CompiledResource,
    op: CompiledOp,
    plans: readonly Plan[]
): Promise<{ readonly denied: readonly WriteVerdict[]; readonly output: Row | null }[]> => {
    const pairs = plans.flatMap(plan => [
        ...plan.steps.filter((step): step is Pair & Step => !('fixed' in step)),
        ...plan.optional.map(view => ({ view, row: plan.after! })),
    ]);
    const verdicts = await evaluation.decide(resource, pairs);
    let at = 0;
    const take = (): Verdict => {
        at += 1;
        return verdicts[at - 1]!;
    };
    return plans.map(plan => {
        const denied: WriteVerdict[] = [];
        const required: CompiledView[] = [];
        for (const step of plan.steps) {
            if ('fixed' in step) {
                denied.push(step.fixed);
                continue;
            }
            const verdict = take();
            if (step.check.startsWith('view:')) {
                required.push(step.view);
            }
            if (verdict.decision !== 'allow') {
                denied.push(writeVerdict(verdict, op, step.check));
            }
        }
        const optional = plan.optional.map(view => ({
            view,
            granted: take().decision === 'allow',
        }));
        return {
            denied,
            output: required.length === 0 ? null : shapeRow(plan.after!, required, optional),
        };
    });
};

/**
 * Decides a write of some rows already checked and loaded: the target view of each existing row, then the plans of
 * the new rows and the targets, so a row that isn't a target loads nothing its write rules read.
 *
 * @param evaluation - the write's evaluation
 * @param resource - the resource written, with its write tiers
 * @param writes - how the resource is written
 * @param op - the op written
 * @param rows - per row: its key, the row as it is (`null` for a new row or a key with no row), and its plan once it is
 * new or a target
 * @param patch - for an update, the patch, whose changed columns the applier is given
 * @returns per row: not found (with the target view's verdict when the row exists), or the checks that denied it and
 * its entry
 */
const decideRows = async (
    evaluation: WriteEvaluation,
    resource: CompiledResource,
    writes: CompiledWrites,
    op: CompiledOp,
    rows: readonly {
        readonly key: Key;
        readonly before: Prepared | null;
        readonly plan: (before: Prepared | null) => Plan | null;
    }[],
    patch: Row | null
): Promise<readonly RowDecision[]> => {
    const existing = rows.filter(row => row.before !== null);
    const targets = await evaluation.decide(
        resource,
        existing.map(row => ({ row: row.before!, view: writes.target }))
    );
    const targetOf = new Map(existing.map((row, at) => [row, targets[at]!]));
    const planned = rows.map(row => {
        const target = targetOf.get(row);
        return {
            row,
            plan: target === undefined || target.decision === 'allow' ? row.plan(row.before) : null,
        };
    });
    const decided = await decidePlans(
        evaluation,
        resource,
        op,
        planned.map(({ plan }) => plan).filter(plan => plan !== null)
    );
    let taken = 0;
    return planned.map(({ row, plan }) => {
        if (plan === null) {
            const target = targetOf.get(row);
            return {
                found: false,
                target: target === undefined ? null : writeVerdict(target, op, 'target'),
            };
        }
        const { denied, output } = decided[taken]!;
        taken += 1;
        return {
            denied,
            found: true,
            entry: {
                output,
                key: row.key,
                before: row.before,
                after: plan.after,
                set:
                    patch === null
                        ? null
                        : freeze(
                              pick(
                                  plan.after!.snapshot,
                                  Object.keys(patch).filter(
                                      column =>
                                          !isSame(
                                              row.before!.values[column],
                                              plan.after!.values[column]
                                          )
                                  )
                              )
                          ),
            },
        };
    });
};

interface Held {
    readonly resource: CompiledResource;
    readonly op: CompiledOp;
    readonly kind: Approval['kind'];
    readonly isMany: boolean;
    readonly entries: readonly Entry[];
}

/**
 * Builds the write calls of a gate (SPEC.md, "Writes").
 *
 * @param engine - what writes need of the gate
 * @returns `authorize`, `authorizeMany` and `apply`
 */
export const createWrites = (
    engine: WriteEngine
): {
    readonly authorize: (resource: string, request: unknown) => Promise<Authorized>;
    readonly authorizeMany: (resource: string, request: unknown) => Promise<AuthorizedMany>;
    readonly apply: (approval: Approval, applier: Applier) => Promise<Applied>;
} => {
    const { policy } = engine;
    const held = new WeakMap<object, Held>();

    const writableOf = (
        name: string
    ): { readonly resource: CompiledResource; readonly writes: CompiledWrites } => {
        const resource = policy.resources.get(name);
        if (resource === undefined) {
            throw new LamassuUsageError(`The policy has no resource ${JSON.stringify(name)}`);
        }
        if (resource.writes === null) {
            throw new LamassuUsageError(`${resource.name} declares no writes`);
        }
        // The resource as writes decide it: its tiers go on to the facts only write rules read
        return {
            resource: { ...resource, tiers: resource.writes.tiers },
            writes: resource.writes,
        };
    };

    /**
     * Checks a new row: every column, each of its type, and nothing else.
     *
     * @param resource - the resource written
     * @param row - the row as handed in
     * @param index - its place in a batch, `null` for a single row
     * @returns the prepared row
     * @throws {InvalidValueError} for a column missing, of the wrong type, or not declared
     */
    const newRow = (resource: CompiledResource, row: unknown, index: number | null): Prepared => {
        if (!isRecord(row)) {
            throw new LamassuUsageError('A new row must be an object');
        }
        const prepared = engine.prepare(
            resource,
            row,
            allColumns(resource),
            (column, message) =>
                new InvalidValueError(
                    Object.hasOwn(row, column)
                        ? message
                        : 'is missing: a new row holds every column',
                    { column, index }
                )
        );
        const extra = Object.keys(row)
            .toSorted(byCodeUnit)
            .find(column => !resource.columns.has(column));
        if (extra !== undefined) {
            throw new InvalidValueError(`isn't a column of ${resource.name}`, {
                index,
                column: extra,
            });
        }
        return prepared;
    };

    // The row an update leaves: every value is checked already, so this can't fail
    const merged = (resource: CompiledResource, before: Prepared, patch: Row): Prepared =>
        engine.prepare(
            resource,
            { ...before.snapshot, ...patch },
            allColumns(resource),
            (column, message) => new InvalidValueError(message, { column })
        );

    /**
     * Checks a request to `authorize` (one row) or `authorizeMany` (`rows` or `keys`, and a `mode`).
     *
     * @param resource - the resource written
     * @param writes - how the resource is written
     * @param request - the request as handed in
     * @param isMany - whether it writes many rows
     * @returns the request, checked
     * @throws {LamassuUsageError} for a request that isn't valid
     * @throws {InvalidValueError} for a row or patch that can't be written
     */
    const parse = (
        resource: CompiledResource,
        writes: CompiledWrites,
        request: Row,
        isMany: boolean
    ): Parsed => {
        const op = opOf(resource, writes, own(request, 'op'));
        const kind = kindOf(op);
        const isCreate = kind === 'create';
        const subject = `${isCreate ? 'row' : 'key'}${isMany ? 's' : ''}`;
        onlyFields(
            request,
            op.name,
            [
                subject,
                'op',
                ...(isMany ? ['mode'] : []),
                ...(kind === 'delete' ? [] : ['optional', 'views']),
                ...(kind === 'update' ? ['patch'] : []),
            ].toSorted(byCodeUnit)
        );
        const views =
            kind === 'delete' ? { required: [], optional: [] } : resultViews(resource, request);
        const given = own(request, subject);
        if (isMany && !isList(given)) {
            throw new LamassuUsageError(
                `${subject} must be an array of ${isCreate ? 'new rows' : 'keys'}`
            );
        }
        const targets = (isMany ? (given as readonly unknown[]) : [given]).map((target, index) => {
            if (!isCreate) {
                return engine.checkKey(resource, target);
            }
            return newRow(resource, target, isMany ? index : null);
        });
        // The first key seen before, found in one pass: a batch may hold tens of thousands of keys
        const seen = new Set<string>();
        const twice = targets.findIndex(target => {
            if (seen.has(target.keyId)) {
                return true;
            }
            seen.add(target.keyId);
            return false;
        });
        if (twice !== -1) {
            throw new LamassuUsageError(
                `The key ${JSON.stringify(targets[twice]!.key)} is written twice`
            );
        }
        return {
            op,
            kind,
            targets,
            views,
            patch: kind === 'update' ? checkPatch(resource, op, own(request, 'patch')) : freeze({}),
        };
    };

    /**
     * Decides a checked request: loads the rows it updates or deletes, then decides them.
     *
     * @param evaluation - the write's evaluation
     * @param resource - the resource written, with its write tiers
     * @param writes - how the resource is written
     * @param parsed - the request, checked
     * @returns per row, how it was decided
     */
    const decideParsed = async (
        evaluation: WriteEvaluation,
        resource: CompiledResource,
        writes: CompiledWrites,
        { op, kind, targets, patch, views }: Parsed
    ): Promise<readonly RowDecision[]> => {
        const befores = kind === 'create' ? [] : await engine.loadRows(resource, targets);
        return decideRows(
            evaluation,
            resource,
            writes,
            op,
            targets.map((target, at) => ({
                key: target.key,
                before: befores[at] ?? null,
                plan: before => {
                    if (kind === 'create') {
                        return createPlan(resource, writes, target, views);
                    }
                    if (before === null) {
                        return null;
                    }
                    return kind === 'delete'
                        ? deletePlan(resource, writes, before)
                        : updatePlan(
                              resource,
                              writes,
                              op,
                              before,
                              merged(resource, before, patch),
                              views
                          );
                },
            })),
            kind === 'update' ? patch : null
        );
    };

    /**
     * Runs a write's evaluation, auditing its code rules however it ends.
     *
     * @param decide - the write, given the evaluation
     * @returns what the write returns
     */
    const evaluated = async <A>(
        decide: (evaluation: WriteEvaluation) => Promise<A>
    ): Promise<A> => {
        const evaluation = engine.evaluation();
        try {
            return await decide(evaluation);
        } finally {
            await evaluation.finish();
        }
    };

    const approve = (
        resource: CompiledResource,
        op: CompiledOp,
        isMany: boolean,
        entries: readonly Entry[]
    ): Approval => {
        const kind = kindOf(op);
        const approval: Approval = freeze({
            kind,
            resource: resource.name,
            op: op.name,
            keys: freeze(entries.map(entry => entry.key)),
        });
        held.set(approval, { resource, op, kind, isMany, entries });
        return approval;
    };

    const outcomeOf = (
        resource: CompiledResource,
        op: CompiledOp,
        decided: RowDecision
    ): Exclude<Authorized, Invalid> => {
        if (!decided.found) {
            return freeze({ outcome: 'not-found' as const });
        }
        if (decided.denied.length > 0) {
            return freeze({ outcome: 'forbidden' as const, verdicts: freeze(decided.denied) });
        }
        return freeze({
            outcome: 'approved' as const,
            approval: approve(resource, op, false, [decided.entry]),
        });
    };

    /**
     * Decides an upsert: the reference of the key column it is scoped by first, since whether the row exists is told
     * only to a writer it allows; then a create when there is no row, or the update `onConflict` names.
     *
     * @param resource - the resource written, with its write tiers
     * @param writes - how the resource is written
     * @param request - the request as handed in
     * @returns what was decided
     * @rejects {LamassuUsageError} for an upsert that isn't valid
     * @rejects {InvalidValueError} for a row or patch that can't be written
     */
    const upsert = async (
        resource: CompiledResource,
        writes: CompiledWrites,
        request: Row
    ): Promise<Authorized> => {
        const scopedBy = writes.upsert;
        if (scopedBy === null) {
            throw new LamassuUsageError(`${resource.name} has no upsert (writes.upsert)`);
        }
        onlyFields(request, 'upsert', ['onConflict', 'op', 'optional', 'row', 'views']);
        const onConflict = own(request, 'onConflict');
        if (!isRecord(onConflict)) {
            throw new LamassuUsageError('An upsert needs onConflict: { op, patch }');
        }
        onlyFields(onConflict, 'onConflict', ['op', 'patch']);
        const update = opOf(resource, writes, own(onConflict, 'op'));
        if (kindOf(update) !== 'update') {
            throw new LamassuUsageError(
                `onConflict.op must be an update of ${resource.name}, not ${update.name}`
            );
        }
        const create = writes.ops.get('create')!;
        const views = resultViews(resource, request);
        const row = newRow(resource, own(request, 'row'), null);
        const patch = checkPatch(resource, update, own(onConflict, 'patch'));
        return evaluated(async evaluation => {
            const [scoped] = await decidePlans(evaluation, resource, create, [
                {
                    steps: [
                        ruleStep(
                            resource,
                            create,
                            `reference:${scopedBy}`,
                            row,
                            writes.references.get(scopedBy)!
                        ),
                    ],
                    optional: [],
                    after: null,
                },
            ]);
            if (scoped!.denied.length > 0) {
                return freeze({ outcome: 'forbidden', verdicts: freeze(scoped!.denied) });
            }
            const [before = null] = await engine.loadRows(resource, [row]);
            const op = before === null ? create : update;
            const [decided] = await decideRows(
                evaluation,
                resource,
                writes,
                op,
                [
                    {
                        before,
                        key: row.key,
                        plan: found =>
                            found === null
                                ? createPlan(resource, writes, row, views)
                                : updatePlan(
                                      resource,
                                      writes,
                                      update,
                                      found,
                                      merged(resource, found, patch),
                                      views
                                  ),
                    },
                ],
                before === null ? null : patch
            );
            // A row whose target view denies it is forbidden: the reference allowed asking, so it isn't hidden
            return decided!.found
                ? outcomeOf(resource, op, decided!)
                : freeze({ outcome: 'forbidden' as const, verdicts: freeze([decided!.target!]) });
        });
    };

    return {
        authorize: async (resourceName, given) => {
            await engine.ready();
            const { resource, writes } = writableOf(resourceName);
            const request = requestOf(given, 'authorize');
            try {
                if (own(request, 'op') === 'upsert') {
                    return await upsert(resource, writes, request);
                }
                const parsed = parse(resource, writes, request, false);
                return await evaluated(async evaluation => {
                    const [decided] = await decideParsed(evaluation, resource, writes, parsed);
                    return outcomeOf(resource, parsed.op, decided!);
                });
            } catch (error) {
                const { outcome, column, message } = invalidOf(error);
                return freeze({ outcome, column, message });
            }
        },
        authorizeMany: async (resourceName, given) => {
            await engine.ready();
            const { resource, writes } = writableOf(resourceName);
            const request = requestOf(given, 'authorizeMany');
            const mode = own(request, 'mode');
            if (mode !== 'all-or-nothing' && mode !== 'permitted-only') {
                throw new LamassuUsageError(
                    "authorizeMany needs mode: 'all-or-nothing' or 'permitted-only'"
                );
            }
            try {
                const parsed = parse(resource, writes, request, true);
                return await evaluated(async evaluation => {
                    const decided = await decideParsed(evaluation, resource, writes, parsed);
                    const found = decided.filter(
                        (row): row is RowDecision & { readonly found: true } => row.found
                    );
                    const permitted = found.filter(row => row.denied.length === 0);
                    if (mode === 'all-or-nothing') {
                        if (found.length < decided.length) {
                            return freeze({ outcome: 'not-found' as const });
                        }
                        const denied = found.flatMap(row => row.denied);
                        if (denied.length > 0) {
                            return freeze({
                                outcome: 'forbidden' as const,
                                verdicts: freeze(denied),
                            });
                        }
                    }
                    return freeze({
                        outcome: 'approved' as const,
                        approval: approve(
                            resource,
                            parsed.op,
                            true,
                            permitted.map(row => row.entry)
                        ) as Approval<readonly unknown[]>,
                        deniedCount: decided.length - permitted.length,
                    });
                });
            } catch (error) {
                return invalidOf(error);
            }
        },
        apply: async (approval, applier) => {
            const write = isRecord(approval) ? held.get(approval) : undefined;
            if (write === undefined) {
                throw new LamassuUsageError(
                    "apply needs an approval this gate's authorize or authorizeMany returned"
                );
            }
            if (typeof applier !== 'function') {
                throw new LamassuUsageError(
                    'apply needs an applier: a function that writes the rows and returns each as written'
                );
            }
            await engine.spend();
            const { resource, op, kind, entries } = write;
            const rows = entries.map(entry => {
                if (kind === 'create') {
                    return freeze({ key: entry.key, row: entry.after!.snapshot });
                }
                return kind === 'delete'
                    ? freeze({ key: entry.key, before: entry.before!.snapshot })
                    : freeze({ key: entry.key, set: entry.set!, before: entry.before!.snapshot });
            });
            const written = await applier(
                freeze({
                    kind,
                    resource: resource.name,
                    op: op.name,
                    rows: freeze(rows),
                }) as ApplierInput
            );
            if (!isList(written) || written.length !== entries.length) {
                throw new LamassuApplyError(
                    resource.name,
                    `must return an array of ${entries.length} rows (or nulls), one per row it was given, in order`
                );
            }
            for (const [at, entry] of entries.entries()) {
                const answer = written[at];
                if (answer === null) {
                    continue;
                }
                const where = `row ${at} (${JSON.stringify(entry.key)})`;
                if (!isRecord(answer)) {
                    throw new LamassuApplyError(
                        resource.name,
                        `${where} must be the row as written, or null when it found the row changed or gone`
                    );
                }
                const expected = kind === 'delete' ? entry.before! : entry.after!;
                const got = engine.prepare(
                    resource,
                    answer,
                    allColumns(resource),
                    (column, message) =>
                        new LamassuApplyError(resource.name, `${where}: ${column} ${message}`)
                );
                const differs = allColumns(resource)
                    .values()
                    .find(column => !isSame(got.values[column], expected.values[column]));
                if (differs !== undefined) {
                    throw new LamassuApplyError(
                        resource.name,
                        `${where}: ${differs} isn't what the approval holds, so the write isn't the one approved`
                    );
                }
            }
            if (written.includes(null)) {
                return freeze({ outcome: 'conflict' as const });
            }
            const after = entries.map(entry => entry.output);
            return freeze({
                outcome: 'ok' as const,
                after: write.isMany ? freeze(after) : after[0]!,
            });
        },
    };
};
