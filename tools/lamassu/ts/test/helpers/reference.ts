import type { CodeImplementations } from '#internal/lib/analyze.js';
import type {
    Condition,
    FactType,
    Operand,
    PolicyDocument,
    RuleDocument,
    RuleSetDocument,
} from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';
import * as fc from 'fast-check';
import { domainDocument } from '#test/helpers/domain.js';

/**
 * Random policies over the example domain's schema, and a naive reference model of SPEC.md: what a row's verdict is
 * with every fact known at once, evaluated straight from the policy document. It shares no code with the analyzer or
 * the gate, so the gate's tiers, partial evaluation, memos and settling are checked against "no deny rule holds and
 * some rule in play holds", with SQL's three-valued logic.
 */

type Row = Readonly<Record<string, unknown>>;

const pick = <T>(...options: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...options);

// Typed operand pools per resource, each operand valid for the domain's schema
const subject: Operand = { context: 'subject' };
const now: Operand = { context: 'now' };
const pools = {
    folder: {
        strings: [
            { column: 'id' },
            { column: 'workspaceId' },
            { column: 'orgId' },
            { column: 'name' },
            subject,
            { literal: 'w1' },
            { literal: 'acme' },
            { literal: 'ada' },
        ],
        sets: [
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { fact: 'orgAncestors' },
            { literal: ['w1', 'acme', 'ada'] },
            { literal: [] },
        ],
        timestamps: [now, { literal: 1000 }, { literal: 2000 }],
        booleans: [{ fact: 'suspended' }, { literal: true }, { literal: false }],
        nullables: [subject],
    },
    document: {
        strings: [
            { column: 'id' },
            { column: 'folderId' },
            { column: 'workspaceId' },
            { column: 'orgId' },
            { column: 'createdBy' },
            subject,
            { literal: 'w1' },
            { literal: 'acme' },
            { literal: 'ada' },
            { literal: 'f1' },
        ],
        sets: [
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { fact: 'orgAncestors' },
            { fact: 'share', field: 'views' },
            { literal: ['envelope', 'w1', 'acme'] },
            { literal: [] },
        ],
        timestamps: [
            { column: 'createdAt' },
            { column: 'archivedAt' },
            { fact: 'share', field: 'expiresAt' },
            now,
            { literal: 1000 },
            { literal: 2000 },
        ],
        booleans: [
            { fact: 'suspended' },
            { fact: 'legalHold' },
            { literal: true },
            { literal: false },
        ],
        nullables: [
            subject,
            { column: 'folderId' },
            { column: 'archivedAt' },
            { fact: 'share' },
            { fact: 'share', field: 'expiresAt' },
        ],
    },
    attachment: {
        strings: [
            { column: 'id' },
            { column: 'documentId' },
            { column: 'filename' },
            subject,
            { literal: 'd1' },
            { literal: 'ada' },
        ],
        sets: [
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { literal: ['d1', 'ada'] },
            { literal: [] },
        ],
        timestamps: [now, { literal: 1000 }, { literal: 2000 }],
        booleans: [
            { column: 'malware' },
            { fact: 'suspended' },
            { literal: true },
            { literal: false },
        ],
        nullables: [subject],
    },
} as const satisfies Record<string, Record<string, readonly Operand[]>>;

type PoolResource = keyof typeof pools;

// Delegations each view may contain: always toward views later in this list, so no policy has a cycle
const delegations: Readonly<Record<string, readonly Condition[]>> = {
    'attachment.content': [
        { visible: { view: 'document.body', via: ['documentId'] } },
        { visible: { view: 'document.envelope', via: ['documentId'] } },
    ],
    'document.body': [
        { visible: { view: 'document.envelope', via: ['id'] } },
        { visible: { view: 'folder.envelope', via: ['folderId'] } },
    ],
    'document.envelope': [{ visible: { view: 'folder.envelope', via: ['folderId'] } }],
    'folder.envelope': [],
};

const leaf = (resource: PoolResource, viewId: string): fc.Arbitrary<Condition> => {
    const pool = pools[resource];
    const pair = (ops: readonly string[], operands: readonly Operand[]): fc.Arbitrary<Condition> =>
        fc
            .tuple(pick(...ops), pick(...operands), pick(...operands))
            .map(([op, left, right]) => ({ [op]: [left, right] }) as unknown as Condition);
    const options: fc.Arbitrary<Condition>[] = [
        pick<Condition>({ const: true }, { const: false }),
        pair(['eq', 'ne'], pool.strings),
        pair(['eq', 'ne', 'lt', 'le', 'gt', 'ge'], pool.timestamps),
        pair(['eq', 'ne'], pool.booleans),
        fc
            .tuple(pick(...pool.strings), pick(...pool.sets))
            .map(([element, set]): Condition => ({ in: [element, set] })),
        pair(['intersects'], pool.sets),
        pick(...pool.nullables).map((operand): Condition => ({ isNull: operand })),
    ];
    const targets = delegations[viewId]!;
    if (targets.length > 0) {
        // Twice, so delegations are common enough to matter
        options.push(pick(...targets), pick(...targets));
    }
    return fc.oneof(...options);
};

const condition = (resource: PoolResource, viewId: string): fc.Arbitrary<Condition> =>
    fc.letrec<{ node: Condition }>(tie => ({
        node: fc.oneof(
            { depthSize: 'small', withCrossShrink: true },
            leaf(resource, viewId),
            fc
                .tuple(pick('and', 'or'), tie('node'), tie('node'))
                .map(
                    ([op, left, right]): Condition =>
                        ({ [op]: [left, right] }) as unknown as Condition
                ),
            tie('node').map((part): Condition => ({ not: part }))
        ),
    })).node;

const rules = (
    resource: PoolResource,
    viewId: string,
    prefix: string,
    maxLength: number
): fc.Arbitrary<RuleDocument[]> =>
    fc.array(fc.tuple(condition(resource, viewId), fc.boolean()), { maxLength }).map(list =>
        list.map(([ruleCondition, hasReason], index) => ({
            name: `${prefix}${index}`,
            condition: ruleCondition,
            ...(hasReason && { reason: `${prefix}${index}-reason` }),
        }))
    );

const views = (resource: PoolResource) => {
    const declared: Readonly<Record<string, { readonly columns: readonly string[] }>> =
        domainDocument.resources[resource].views;
    return fc.record(
        Object.fromEntries(
            Object.entries(declared).map(([name, view]) => {
                const viewId = `${resource}.${name}`;
                return [
                    name,
                    fc.record({
                        columns: fc.constant(view.columns),
                        allow: rules(resource, viewId, 'allow', 3),
                        deny: rules(resource, viewId, 'deny', 2),
                        boundary: rules(resource, viewId, 'boundary', 2),
                    }),
                ];
            })
        )
    );
};

/**
 * Random policies over the example domain's schema: its facts, resources and views, with random allow, deny and boundary
 * rules that type-check and delegate without cycles.
 */
export const randomPolicy: fc.Arbitrary<PolicyDocument> = fc
    .record({
        folder: views('folder'),
        document: views('document'),
        attachment: views('attachment'),
    })
    .map(
        (written): PolicyDocument => ({
            ...domainDocument,
            resources: Object.fromEntries(
                Object.entries(domainDocument.resources).map(([name, resource]) => [
                    name,
                    { ...resource, views: written[name as PoolResource] },
                ])
            ),
        })
    );

/**
 * What a reference evaluation is given: the policy, the world the loaders read, which loads are left out, the
 * principal and the clock.
 */
export interface ReferenceSetting {
    readonly policy: PolicyDocument;
    readonly world: MemoryWorld;
    readonly withoutLoad: readonly string[];
    readonly principal: Principal;
    readonly now: number;
    /**
     * The code rules' functions, for a policy that has some.
     */
    readonly code?: CodeImplementations;
    /**
     * For a write, the row as it leaves it, which `after` reads; `null` for a delete. A service then plays the allow
     * rules, as the user it writes about does (SPEC.md section 14).
     */
    readonly after?: Row | null;
}

type Value = { readonly known: false } | { readonly known: true; readonly value: unknown };
type Truth = 'unknown' | boolean;

/**
 * The subject a principal acts as or about: none for an unbounded service.
 *
 * @param principal - any principal
 * @returns its subject, or `null`
 */
export const subjectOf = (principal: Principal): unknown => {
    if (principal.kind === 'user') {
        return principal.id;
    }
    if (principal.kind === 'delegated') {
        return principal.user;
    }
    return principal.kind === 'service' ? principal.about : null;
};

const isInScope = (principal: Principal, viewId: string): boolean =>
    principal.kind === 'user' || principal.scope.includes(viewId);

const isSameKey = (key: Row, row: Row): boolean =>
    Object.entries(key).every(([column, value]) => row[column] === value);

const absentOf = (type: FactType): unknown => {
    if (typeof type !== 'string') {
        return null;
    }
    return type.startsWith('set<') ? [] : false;
};

const rowFactValue = (
    setting: ReferenceSetting,
    resource: string,
    fact: string,
    row: Row
): Value => {
    const facts = setting.world.resources?.[resource]?.facts ?? {};
    // Its own only: a fact may be named like a method every object has
    if (!Object.hasOwn(facts, fact)) {
        return { known: false };
    }
    const entries = facts[fact]!;
    const declared = setting.policy.resources[resource]!.facts.find(item => item.name === fact)!;
    if (
        declared.relation !== undefined &&
        (declared.key.some(column => row[column] === null) ||
            (declared.relation === 'keyAndSubject' && subjectOf(setting.principal) === null))
    ) {
        // A key that matches no row of the relation has the absent value, whatever the world says
        return { known: true, value: absentOf(declared.type) };
    }
    const entry = entries.find(candidate => isSameKey(candidate.key, row));
    if (entry === undefined) {
        throw new Error(`The world doesn't answer ${resource}.${fact} for ${JSON.stringify(row)}`);
    }
    return { known: true, value: entry.value };
};

// A fact's value for a row: the viewer fact of that name, or else the row fact.
const factValue = (setting: ReferenceSetting, resource: string, name: string, row: Row): Value => {
    if (setting.policy.facts.every(fact => fact.name !== name)) {
        return rowFactValue(setting, resource, name, row);
    }
    const facts = setting.world.facts ?? {};
    return Object.hasOwn(facts, name) ? { known: true, value: facts[name] } : { known: false };
};

const operandValue = (
    setting: ReferenceSetting,
    resource: string,
    row: Row,
    operand: Operand
): Value => {
    if ('column' in operand) {
        return { known: true, value: row[operand.column] };
    }
    if ('after' in operand) {
        return { known: true, value: setting.after![operand.after] };
    }
    if ('context' in operand) {
        return {
            known: true,
            value: operand.context === 'now' ? setting.now : subjectOf(setting.principal),
        };
    }
    if ('literal' in operand) {
        return { known: true, value: operand.literal };
    }
    const fact = factValue(setting, resource, operand.fact, row);
    if (!fact.known || !('field' in operand)) {
        return fact;
    }
    const record = fact.value as Readonly<Record<string, unknown>> | null;
    return { known: true, value: record === null ? null : record[operand.field] };
};

const not = (truth: Truth): Truth => (truth === 'unknown' ? truth : !truth);

/**
 * Evaluates a condition with every fact known, in SQL's three-valued logic.
 *
 * @param setting - policy, world, principal and clock
 * @param resource - the row's resource
 * @param row - the row being decided
 * @param node - the condition
 * @returns true, false or unknown
 */
const truthOf = (setting: ReferenceSetting, resource: string, row: Row, node: Condition): Truth => {
    if ('const' in node) {
        return node.const;
    }
    if ('and' in node || 'or' in node) {
        const isAnd = 'and' in node;
        const parts = new Set(
            (isAnd ? node.and : node.or).map(part => truthOf(setting, resource, row, part))
        );
        if (parts.has(!isAnd)) {
            return !isAnd;
        }
        return parts.has('unknown') ? 'unknown' : isAnd;
    }
    if ('not' in node) {
        return not(truthOf(setting, resource, row, node.not));
    }
    if ('isNull' in node) {
        const value = operandValue(setting, resource, row, node.isNull);
        return value.known ? value.value === null : 'unknown';
    }
    if ('visible' in node) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- mutual recursion: a delegation reads the target's standing, decided by its rules
        return visibleTruth(setting, resource, row, node.visible.view, node.visible.via);
    }
    if ('code' in node) {
        const { columns, facts } = setting.policy.resources[resource]!.code.find(
            rule => rule.name === node.code
        )!;
        const values = facts.map(name => factValue(setting, resource, name, row));
        if (values.some(value => !value.known)) {
            return 'unknown';
        }
        return setting.code![resource]![node.code]!(
            Object.fromEntries(columns.map(column => [column, row[column]])),
            Object.fromEntries(
                facts.map((name, index) => [name, (values[index] as { value: unknown }).value])
            ),
            { now: setting.now, subject: subjectOf(setting.principal) as number | string | null }
        );
    }
    const [op, [left, right]] = Object.entries(node)[0] as [string, [Operand, Operand]];
    const a = operandValue(setting, resource, row, left);
    const b = operandValue(setting, resource, row, right);
    if (!a.known || !b.known || a.value === null || b.value === null) {
        return 'unknown';
    }
    const x = a.value as never;
    const y = b.value as never;
    switch (op) {
        case 'eq': {
            return x === y;
        }
        case 'ne': {
            return x !== y;
        }
        case 'lt': {
            return x < y;
        }
        case 'le': {
            return x <= y;
        }
        case 'gt': {
            return x > y;
        }
        case 'ge': {
            return x >= y;
        }
        case 'in': {
            return (y as readonly unknown[]).includes(x);
        }
        default: {
            return (x as readonly unknown[]).some(item => (y as readonly unknown[]).includes(item));
        }
    }
};

/**
 * `visible(view, via)` with every fact known: false for a null via value or a missing row, unknown outside the scope or
 * without a loader, otherwise the target's standing.
 *
 * @param setting - policy, world, principal and clock
 * @param resource - the delegating row's resource
 * @param row - the delegating row
 * @param viewId - the view delegated to
 * @param via - the delegating row's columns holding the target's key
 * @returns true, false or unknown
 */
const visibleTruth = (
    setting: ReferenceSetting,
    resource: string,
    row: Row,
    viewId: string,
    via: readonly string[]
): Truth => {
    const values = via.map(column => row[column]);
    if (values.includes(null)) {
        return false;
    }
    if (!isInScope(setting.principal, viewId)) {
        return 'unknown';
    }
    const [targetName, viewName] = viewId.split('.') as [string, string];
    const target = setting.policy.resources[targetName]!;
    const isSelf =
        targetName === resource &&
        target.key.length === via.length &&
        target.key.every((column, index) => via[index] === column);
    let targetRow: Row | undefined = row;
    if (!isSelf) {
        if (setting.withoutLoad.includes(targetName)) {
            return 'unknown';
        }
        targetRow = setting.world.resources?.[targetName]?.rows?.find(candidate =>
            target.key.every((column, index) => candidate[column] === values[index])
        );
    }
    if (targetRow === undefined) {
        return false;
    }
    // eslint-disable-next-line @typescript-eslint/no-use-before-define -- mutual recursion: a standing's rules may delegate again
    const standing = standingOf(setting, targetName, viewName, targetRow);
    if (standing.decision === 'allow') {
        return true;
    }
    return standing.definite ? false : 'unknown';
};

/**
 * A view's verdict for a row with every fact known.
 */
export interface ReferenceVerdict {
    readonly decision: 'allow' | 'deny';
    /**
     * Whether the decision rests on no unknown: an allow, a deny rule that is true, or every rule in play false.
     */
    readonly definite: boolean;
}

const standingOf = (
    setting: ReferenceSetting,
    resource: string,
    viewName: string,
    row: Row
): ReferenceVerdict => {
    if (!isInScope(setting.principal, `${resource}.${viewName}`)) {
        return { decision: 'deny', definite: false };
    }
    // eslint-disable-next-line @typescript-eslint/no-use-before-define -- mutual recursion, as above
    return rulesVerdict(
        setting,
        resource,
        setting.policy.resources[resource]!.views[viewName]!,
        row
    );
};

/**
 * What a view's rules, or a write check's, say of a row with every fact known, whatever the principal's scope.
 *
 * @param setting - policy, world, principal and clock
 * @param resource - the row's resource
 * @param decided - the rules, of which a service reads only the boundary, unless it writes
 * @param decided.allow - one must hold, for a principal that acts for a user
 * @param decided.deny - none may hold
 * @param decided.boundary - one must hold, for a service that reads; a write check has none
 * @param row - the row they read
 * @returns the decision, and whether it is definite
 */
export const rulesVerdict = (
    setting: ReferenceSetting,
    resource: string,
    decided: RuleSetDocument & { readonly boundary?: readonly RuleDocument[] },
    row: Row
): ReferenceVerdict => {
    const denies = decided.deny.map(rule => truthOf(setting, resource, row, rule.condition));
    const kind = setting.principal.kind;
    const isUnbounded = kind === 'unbounded-service';
    let inPlay = decided.allow;
    if (isUnbounded) {
        inPlay = [];
    } else if (kind === 'service' && setting.after === undefined) {
        inPlay = decided.boundary!;
    }
    const allows = inPlay.map(rule => truthOf(setting, resource, row, rule.condition));
    // An unknown deny rule holds, and an unknown allow or boundary rule doesn't
    const isDenied = denies.some(truth => truth !== false);
    if (!isDenied && (isUnbounded || allows.includes(true))) {
        return { decision: 'allow', definite: true };
    }
    return {
        decision: 'deny',
        definite: denies.includes(true) || (!isUnbounded && allows.every(truth => truth === false)),
    };
};

/**
 * Every view's verdict for every row, row by row, as the reference model decides it.
 *
 * @param setting - policy, world, principal and clock
 * @param resource - the rows' resource
 * @param rows - rows handed in
 * @param viewNames - views asked for
 * @returns one verdict per row and view
 */
export const referenceVerdicts = (
    setting: ReferenceSetting,
    resource: string,
    rows: readonly Row[],
    viewNames: readonly string[]
): ReferenceVerdict[] =>
    rows.flatMap(row => viewNames.map(viewName => standingOf(setting, resource, viewName, row)));

const denySources = (
    policy: PolicyDocument,
    resourceName: string,
    node: Condition,
    out: Set<string>
): void => {
    if ('and' in node || 'or' in node) {
        const parts = 'and' in node ? node.and : node.or;
        for (const part of parts) {
            denySources(policy, resourceName, part, out);
        }
    } else if ('not' in node) {
        denySources(policy, resourceName, node.not, out);
    } else if ('visible' in node) {
        const [target] = node.visible.view.split('.') as [string];
        const key = policy.resources[target]!.key;
        const isSelf =
            target === resourceName &&
            key.length === node.visible.via.length &&
            key.every((column, index) => node.visible.via[index] === column);
        if (!isSelf) {
            out.add(`load ${target}`);
        }
    } else if (!('const' in node) && !('code' in node)) {
        const operands: readonly Operand[] =
            'isNull' in node ? [node.isNull] : (Object.values(node)[0] as readonly Operand[]);
        for (const operand of operands) {
            if (!('fact' in operand)) {
                continue;
            }

            const isViewer = policy.facts.some(fact => fact.name === operand.fact);
            out.add(isViewer ? `fact ${operand.fact}` : `${resourceName} ${operand.fact}`);
        }
    }
};

/**
 * Whether creating a gate must fail: some source a deny rule reads (directly, not through a delegation) is missing.
 *
 * @param setting - policy, world and which loads are left out
 * @returns whether a required source is missing
 */
export const isMissingRequired = (
    setting: Pick<ReferenceSetting, 'policy' | 'withoutLoad' | 'world'>
): boolean => {
    const required = new Set<string>();
    for (const [name, resource] of Object.entries(setting.policy.resources)) {
        for (const view of Object.values(resource.views)) {
            for (const rule of view.deny) {
                denySources(setting.policy, name, rule.condition, required);
            }
        }
    }
    return [...required].some(source => {
        const [where, name] = source.split(' ') as [string, string];
        if (where === 'load') {
            return setting.withoutLoad.includes(name);
        }
        if (where === 'fact') {
            return !Object.hasOwn(setting.world.facts ?? {}, name);
        }
        return !Object.hasOwn(setting.world.resources?.[where]?.facts ?? {}, name);
    });
};
