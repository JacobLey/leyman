import type {
    Condition,
    FactType,
    GroupDocument,
    Operand,
    PolicyDocument,
    RecordType,
    ResourceDocument,
    RowFactDocument,
    RuleDocument,
    RuleSetDocument,
    ScalarTypeName,
    TransitionDocument,
    ValueTypeName,
    ViewDocument,
} from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * Draws from one fixed sequence, so a seed always makes the same policy and world.
 */
export interface Draw {
    /**
     * True with this probability.
     */
    readonly chance: (probability: number) => boolean;
    /**
     * An integer from 0 up to, and not including, `below`.
     */
    readonly int: (below: number) => number;
    readonly pick: <T>(options: readonly T[]) => T;
    readonly shuffle: <T>(items: readonly T[]) => T[];
    /**
     * Each item with this probability, in order.
     */
    readonly some: <T>(items: readonly T[], probability: number) => T[];
}

/**
 * Starts a sequence: Park and Miller's minimal standard generator, whose products stay safe integers.
 *
 * @param seed - a positive integer
 * @returns the draws
 */
export const drawFrom = (seed: number): Draw => {
    let state = seed;
    const next = (): number => {
        state = (state * 48_271) % 2_147_483_647;
        return state / 2_147_483_647;
    };
    // Seeds next to each other start close together: the first few draws are thrown away
    Array.from({ length: 2 }, next);
    const int = (below: number): number => Math.floor(next() * below);
    return {
        int,
        chance: probability => next() < probability,
        pick: options => options[int(options.length)]!,
        shuffle: items =>
            items
                .map(item => ({ item, at: next() }))
                .toSorted((a, b) => a.at - b.at)
                .map(({ item }) => item),
        some: (items, probability) => items.filter(() => next() < probability),
    };
};

// The empty string, digits, a separator and a quote: what a key built by joining strings would confuse
const strings: readonly string[] = ['', '1', 'a', 'a,b', '"'];
const integers: readonly number[] = [0, 1, 2, -1, Number.MAX_SAFE_INTEGER];
/**
 * First key columns of rows the world doesn't hold, for a create.
 */
const freshKeys = { string: ['n0', 'n1', 'n2'], integer: [1000, 1001, 1002] } as const;

const valueTypes = [
    'string',
    'integer',
    'boolean',
    'timestamp',
    'set<string>',
    'set<integer>',
] as const;

const baseOf = (type: string): string => type.replace('?', '');

const scalarsOf = (type: string): readonly (boolean | number | string)[] => {
    if (type === 'boolean') {
        return [true, false];
    }
    return type === 'string' ? strings : integers;
};

/**
 * Draws a value of a type.
 *
 * @param draw - the sequence
 * @param type - a value type
 * @returns a value as rules read it: null a quarter of the time when it may be
 */
export const drawValue = (draw: Draw, type: ValueTypeName): unknown => {
    if (type.endsWith('?') && draw.chance(0.25)) {
        return null;
    }
    const base = baseOf(type);
    return base.startsWith('set<')
        ? draw.some(scalarsOf(base.slice(4, -1)), 0.3)
        : draw.pick(scalarsOf(base));
};

const drawFactValue = (draw: Draw, type: FactType): unknown => {
    if (typeof type === 'string') {
        return drawValue(draw, type);
    }
    return type.nullable && draw.chance(0.3)
        ? null
        : Object.fromEntries(
              Object.entries(type.fields).map(([field, fieldType]) => [
                  field,
                  drawValue(draw, fieldType),
              ])
          );
};

/**
 * Writes a row in the encodings a driver may return it in: a `bigint`, a `Date`, a set with a value twice.
 *
 * @param draw - the sequence
 * @param resource - whose row it is
 * @param row - its columns, as rules read them
 * @returns the same row, for the gate to read alike
 */
export const encodeRow = (draw: Draw, resource: ResourceDocument, row: Row): Row =>
    Object.fromEntries(
        Object.entries(row).map(([column, value]) => {
            const base = baseOf(resource.columns[column]!);
            if (typeof value === 'number' && draw.chance(0.25)) {
                // The largest integer is no time a Date can hold
                return base === 'timestamp' && Math.abs(value) < 8.64e15
                    ? [column, new Date(value)]
                    : [column, BigInt(value)];
            }
            if (Array.isArray(value) && value.length > 0 && draw.chance(0.25)) {
                return [column, [...(value as readonly unknown[]), value[0]]];
            }
            return [column, value];
        })
    );

/**
 * Undoes `encodeRow` in what the gate returns.
 *
 * @param value - any part of what a call returned
 * @returns it, as rules read it
 */
export const decode = (value: unknown): unknown => {
    if (typeof value === 'bigint') {
        return Number(value);
    }
    if (value instanceof Date) {
        return value.getTime();
    }
    if (Array.isArray(value)) {
        return [...new Set(value.map(item => decode(item)))];
    }
    return typeof value === 'object' && value !== null
        ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, decode(item)]))
        : value;
};

// Names that an object inherits, for what a lookup by name must not find there
const resourceNames = ['item', 'constructor', 'toString'];
const viewNames = ['v1', 'v2', 'v3'];

const drawFactType = (draw: Draw): FactType => {
    const type = (nullable: number): ValueTypeName =>
        `${draw.pick(valueTypes)}${draw.chance(nullable) ? '?' : ''}`;
    const record = (): RecordType => ({
        fields: Object.fromEntries(
            ['f1', 'hasOwnProperty', 'f3']
                .slice(0, 1 + draw.int(3))
                .map(field => [field, type(0.4)])
        ),
        nullable: draw.chance(0.6),
    });
    return draw.pick<() => FactType>([
        () => 'boolean',
        () => 'boolean',
        () => 'boolean',
        () => type(0.3),
        () => type(0.3),
        record,
    ])();
};

// Whether a row fact of this type can say which table it comes from: a set, a nullable record or a boolean.
const isRelational = (type: FactType): boolean =>
    typeof type === 'string'
        ? type === 'boolean' || (type.startsWith('set<') && !type.endsWith('?'))
        : type.nullable;

interface Schema {
    readonly subject: 'integer' | 'string';
    readonly facts: PolicyDocument['facts'];
    readonly resources: Readonly<Record<string, Omit<ResourceDocument, 'views' | 'writes'>>>;
}

const drawSchema = (draw: Draw): Schema => {
    const facts = ['viewer', 'valueOf', 'other'].map(name => ({ name, type: drawFactType(draw) }));
    const resource = (): Schema['resources'][string] => {
        const id = (): ScalarTypeName => draw.pick(['string', 'integer'] as const);
        const isComposite = draw.chance(0.4);
        const any = (): ValueTypeName => `${draw.pick(valueTypes)}${draw.chance(0.4) ? '?' : ''}`;
        const columns: Readonly<Record<string, ValueTypeName>> = {
            k1: id(),
            ...(isComposite && { k2: id() }),
            // Of each type a key may have, nullable and not, for rows to point at each other by
            name: 'string',
            count: 'integer',
            ref: 'string?',
            number: 'integer?',
            isPrototypeOf: any(),
            extra: any(),
        };
        const scalars = Object.keys(columns).filter(column => !columns[column]!.startsWith('set<'));
        const rowFacts = ['fact1', 'fact2', 'propertyIsEnumerable'].map((name): RowFactDocument => {
            const type = drawFactType(draw);
            return {
                name,
                type,
                key: draw.shuffle(scalars).slice(0, 1 + draw.int(2)),
                ...(isRelational(type) &&
                    draw.chance(0.8) && { relation: draw.pick(['key', 'keyAndSubject'] as const) }),
            };
        });
        return {
            columns,
            key: isComposite ? ['k1', 'k2'] : ['k1'],
            immutable: draw.some(Object.keys(columns), 0.5),
            facts: rowFacts,
            code: draw.chance(0.3)
                ? [
                      {
                          name: 'isEven',
                          columns: draw.some(Object.keys(columns), 0.3),
                          facts: draw.some(
                              [...facts, ...rowFacts].map(fact => fact.name),
                              0.2
                          ),
                      },
                  ]
                : [],
        };
    };
    return {
        facts,
        subject: draw.pick(['string', 'integer'] as const),
        resources: Object.fromEntries(resourceNames.map(name => [name, resource()])),
    };
};

/**
 * The code rule of every resource that has one: a boolean that depends on everything it is given.
 *
 * @param row - the columns it declares
 * @param facts - the facts it declares
 * @param context - the rule context
 * @param context.now - the gate's `now`
 * @returns whether their JSON has an even length
 */
export const isEven = (row: Row, facts: Row, { now }: { readonly now: number }): boolean =>
    // A set comes as its loader or caller wrote it, a value twice included
    JSON.stringify(decode([row, facts, now])).length % 2 === 0;

/**
 * Draws conditions that type-check over a schema.
 */
interface Conditions {
    /**
     * A condition of at most this many levels of `and`, `or` and `not` over its leaves.
     */
    readonly condition: (resource: string, depth: number, canReadAfter?: boolean) => Condition;
    readonly rules: (
        resource: string,
        most: number,
        depth: number,
        canReadAfter?: boolean
    ) => RuleDocument[];
    /**
     * Lets later conditions delegate to a view whose own rules are drawn, so no delegations go round.
     */
    readonly allowDelegation: (resource: string, view: string) => void;
}

const drawConditions = (draw: Draw, schema: Schema): Conditions => {
    const targets: { readonly resource: string; readonly view: string }[] = [];

    // Every operand a rule of the resource may read, with its type.
    const operandsOf = (
        resourceName: string,
        canReadAfter: boolean
    ): readonly { readonly operand: Operand; readonly type: string }[] => {
        const resource = schema.resources[resourceName]!;
        return [
            ...Object.entries(resource.columns).flatMap(([column, type]) => [
                { type, operand: { column } },
                ...(canReadAfter ? [{ type, operand: { after: column } }] : []),
            ]),
            ...[...schema.facts, ...resource.facts].flatMap(({ name: fact, type }) => [
                // A whole record can only be tested for null
                ...(typeof type === 'string' || type.nullable
                    ? [{ type: typeof type === 'string' ? type : 'record?', operand: { fact } }]
                    : []),
                ...Object.entries(typeof type === 'string' ? {} : type.fields).map(
                    ([field, fieldType]) => ({
                        type:
                            typeof type === 'object' && type.nullable
                                ? `${baseOf(fieldType)}?`
                                : fieldType,
                        operand: { fact, field },
                    })
                ),
            ]),
            { type: 'timestamp', operand: { context: 'now' } },
            { type: `${schema.subject}?`, operand: { context: 'subject' } },
            ...valueTypes.map(type => ({
                type,
                operand: { literal: drawValue(draw, type) } as Operand,
            })),
        ];
    };

    const delegation = (resourceName: string): Condition | null => {
        const target = draw.pick(targets);
        const { columns } = schema.resources[resourceName]!;
        const wanted = schema.resources[target.resource]!;
        const via: string[] = [];
        for (const key of wanted.key) {
            const free = Object.keys(columns).filter(
                column => !via.includes(column) && baseOf(columns[column]!) === wanted.columns[key]
            );
            // Often to the same row, which needs no load
            if (target.resource === resourceName && free.includes(key) && draw.chance(0.4)) {
                via.push(key);
            } else if (free.length > 0) {
                via.push(draw.pick(free));
            }
        }
        return via.length === wanted.key.length
            ? { visible: { view: `${target.resource}.${target.view}`, via } }
            : null;
    };

    const comparison = (resourceName: string, canReadAfter: boolean): Condition => {
        const operands = operandsOf(resourceName, canReadAfter);
        const ofType = (type: string): Operand =>
            draw.pick(operands.filter(entry => baseOf(entry.type) === type)).operand;
        const left = draw.pick(operands);
        const type = baseOf(left.type);
        if (type === 'record') {
            return { isNull: left.operand };
        }
        if (type.startsWith('set<')) {
            return draw.chance(0.5)
                ? { intersects: [left.operand, ofType(type)] }
                : { in: [ofType(type.slice(4, -1)), left.operand] };
        }
        const ops =
            type === 'string' || type === 'boolean'
                ? (['eq', 'ne'] as const)
                : (['eq', 'ne', 'lt', 'le', 'gt', 'ge'] as const);
        return { [draw.pick(ops)]: [left.operand, ofType(type)] } as unknown as Condition;
    };

    const leaf = (resourceName: string, canReadAfter: boolean): Condition => {
        const resource = schema.resources[resourceName]!;
        const kind = draw.int(20);
        if (kind < 5 && targets.length > 0) {
            const found = delegation(resourceName);
            if (found !== null) {
                return found;
            }
        }
        if (kind === 5) {
            return { const: draw.chance(0.5) };
        }
        if (kind === 6 && resource.code.length > 0) {
            return { code: 'isEven' };
        }
        if (kind < 10) {
            const nullable = operandsOf(resourceName, canReadAfter).filter(entry =>
                entry.type.endsWith('?')
            );
            return { isNull: draw.pick(nullable).operand };
        }
        const flags = resource.facts.filter(fact => fact.type === 'boolean');
        if (kind < 15 && flags.length > 1) {
            // Two row facts of one comparison, which a scope reads together
            const [a, b] = draw.shuffle(flags) as [RowFactDocument, RowFactDocument];
            const pair = [{ fact: a.name }, { fact: b.name }] as const;
            return draw.chance(0.5) ? { eq: pair } : { ne: pair };
        }
        return comparison(resourceName, canReadAfter);
    };

    const condition: Conditions['condition'] = (resourceName, depth, canReadAfter = false) => {
        if (depth === 0 || draw.chance(0.55)) {
            return leaf(resourceName, canReadAfter);
        }
        const part = (): Condition => condition(resourceName, depth - 1, canReadAfter);
        const parts = (): Condition[] => Array.from({ length: 1 + draw.int(3) }, part);
        return draw.pick([
            () => ({ not: part() }),
            () => ({ and: parts() }),
            () => ({ or: parts() }),
        ])();
    };
    return {
        condition,
        rules: (resourceName, most, depth, canReadAfter) =>
            Array.from({ length: draw.int(most + 1) }, (_, index) => ({
                name: `rule${index}`,
                condition: condition(resourceName, depth, canReadAfter),
            })),
        allowDelegation: (resource, view) => {
            targets.push({ resource, view });
        },
    };
};

const drawWrites = (
    draw: Draw,
    resourceName: string,
    resource: Schema['resources'][string],
    { rules }: Conditions
): ResourceDocument['writes'] => {
    const ruleSet = (canReadAfter = false): RuleSetDocument => ({
        allow: rules(resourceName, 3, 2, canReadAfter),
        deny: rules(resourceName, 1, 1, canReadAfter),
    });
    const transitions = (type: string): readonly TransitionDocument[] => {
        const values = scalarsOf(type);
        const steps = values.flatMap(from =>
            values.filter(to => to !== from).map(to => ({ from, to }))
        );
        return draw
            .shuffle(steps)
            .slice(0, 1 + draw.int(steps.length))
            .map(step => ({ ...step, rules: ruleSet(true) }));
    };
    const groups: Record<string, GroupDocument> = {};
    let left = draw.shuffle(
        Object.keys(resource.columns).filter(
            column => !resource.immutable.includes(column) && !resource.key.includes(column)
        )
    );
    while (left.length > 0) {
        const name = `group${Object.keys(groups).length}`;
        const [first] = left as [string];
        const type = resource.columns[first]!;
        if (['string', 'integer', 'boolean'].includes(type) && draw.chance(0.4)) {
            groups[name] = { columns: [first], transitions: transitions(type) };
            left = left.slice(1);
            continue;
        }
        const size = 1 + draw.int(3);
        const columns = left.slice(0, size);
        left = left.slice(size);
        groups[name] = draw.chance(0.5)
            ? { columns, leave: ruleSet(), enter: ruleSet() }
            : { columns, rules: ruleSet(true) };
    }
    const after = () =>
        draw.chance(0.6)
            ? { keepsVisible: draw.pick(viewNames) }
            : { mayLoseVisibility: 'handed-off' };
    const names = Object.keys(groups);
    return {
        groups,
        target: draw.pick(viewNames),
        references: Object.fromEntries(
            draw.some(['ref', 'number', 'k1'], 0.5).map(column => [column, ruleSet()])
        ),
        create: { rules: ruleSet(), after: after() },
        update: ruleSet(true),
        delete: ruleSet(),
        ops:
            names.length === 0
                ? {}
                : {
                      all: { groups: names, after: after() },
                      one: { groups: [draw.pick(names)], after: after() },
                  },
    };
};

/**
 * Draws a policy whole: its columns, facts, resources and views, and rules over them that type-check and delegate
 * without going round.
 *
 * @param draw - the sequence
 * @param hasWrites - whether its resources have write rules too
 * @returns the document, which `definePolicy` accepts
 */
export const drawPolicy = (draw: Draw, hasWrites: boolean): PolicyDocument => {
    const schema = drawSchema(draw);
    const conditions = drawConditions(draw, schema);
    const views: Readonly<Record<string, Record<string, ViewDocument>>> = Object.fromEntries(
        resourceNames.map(name => [name, {}])
    );
    const allViews = resourceNames.flatMap(resource => viewNames.map(view => ({ resource, view })));
    for (const { resource, view } of draw.shuffle(allViews)) {
        const { key, columns } = schema.resources[resource]!;
        const others = Object.keys(columns).filter(column => !key.includes(column));
        // One rule on its own, so that most views let something through
        const last = (): RuleDocument => ({
            name: 'last',
            condition: conditions.condition(resource, 0),
        });
        views[resource]![view] = {
            columns: [...key, ...draw.some(others, 0.5)],
            allow: [...conditions.rules(resource, 3, 2), last()],
            deny: conditions.rules(resource, 2, 1),
            boundary: [...conditions.rules(resource, 2, 2), last()],
        };
        conditions.allowDelegation(resource, view);
    }
    return {
        lamassu: '0.3',
        subject: schema.subject,
        facts: schema.facts,
        resources: Object.fromEntries(
            Object.entries(schema.resources).map(([name, resource]) => [
                name,
                {
                    ...resource,
                    views: views[name]!,
                    ...(hasWrites && { writes: drawWrites(draw, name, resource, conditions)! }),
                },
            ])
        ),
    };
};

/**
 * Draws a row of a resource.
 *
 * @param draw - the sequence
 * @param resource - its resource
 * @returns its columns
 */
export const drawRow = (draw: Draw, resource: ResourceDocument): Row =>
    Object.fromEntries(
        Object.entries(resource.columns).map(([column, type]) => [column, drawValue(draw, type)])
    );

/**
 * Draws a row with a key no row of a drawn world has.
 *
 * @param draw - the sequence
 * @param resource - its resource
 * @returns its columns
 */
export const drawFreshRow = (draw: Draw, resource: ResourceDocument): Row => ({
    ...drawRow(draw, resource),
    k1: draw.pick<number | string>(freshKeys[resource.columns.k1 as 'integer' | 'string']),
});

/**
 * Draws a world: some rows of each resource, and a value of every fact for every key it can be asked for. A fact no
 * deny rule reads is sometimes left out, as a source the app doesn't give.
 *
 * @param draw - the sequence
 * @param policy - what the world is for
 * @param required - the facts that must have a source
 * @param required.viewerFacts - those of the viewer
 * @param required.rowFacts - those of each resource's rows
 * @returns its rows and fact values
 */
export const drawWorld = (
    draw: Draw,
    policy: PolicyDocument,
    required: {
        readonly viewerFacts: readonly string[];
        readonly rowFacts: Readonly<Record<string, readonly string[]>>;
    }
): MemoryWorld => {
    const valuesOf = (resource: ResourceDocument, column: string): readonly unknown[] => {
        const type = resource.columns[column]!;
        return [
            ...scalarsOf(baseOf(type)),
            ...(type.endsWith('?') ? [null] : []),
            ...(column === 'k1' ? freshKeys[type as 'integer' | 'string'] : []),
        ];
    };
    const keysOf = (resource: ResourceDocument, columns: readonly string[]): readonly Row[] => {
        let keys: readonly Row[] = [{}];
        for (const column of columns) {
            keys = keys.flatMap(key =>
                valuesOf(resource, column).map(value => ({ ...key, [column]: value }))
            );
        }
        return keys;
    };
    const isGiven = (needed: readonly string[] | undefined, fact: string): boolean =>
        needed?.includes(fact) === true || draw.chance(0.8);
    return {
        facts: Object.fromEntries(
            policy.facts
                .filter(({ name }) => isGiven(required.viewerFacts, name))
                .map(({ name, type }) => [name, drawFactValue(draw, type)])
        ),
        resources: Object.fromEntries(
            Object.entries(policy.resources).map(([name, resource]) => {
                const rows = Array.from({ length: 10 }, () => drawRow(draw, resource));
                const byKey = new Map(
                    rows.map(row => [JSON.stringify(resource.key.map(column => row[column])), row])
                );
                const needed = Object.hasOwn(required.rowFacts, name)
                    ? required.rowFacts[name]
                    : undefined;
                return [
                    name,
                    {
                        rows: byKey.values().toArray(),
                        facts: Object.fromEntries(
                            resource.facts
                                .filter(fact => isGiven(needed, fact.name))
                                .map(fact => [
                                    fact.name,
                                    keysOf(resource, fact.key).map(key => ({
                                        key,
                                        value: drawFactValue(draw, fact.type),
                                    })),
                                ])
                        ),
                    },
                ];
            })
        ),
    };
};

/**
 * Draws a principal of any kind, whose scope lists all of the policy's views and write ops, or most.
 *
 * @param draw - the sequence
 * @param policy - what the principal may be scoped to
 * @returns who asks
 */
export const drawPrincipal = (draw: Draw, policy: PolicyDocument): Principal => {
    const ids = Object.entries(policy.resources).flatMap(([name, { views, writes }]) =>
        [
            ...Object.keys(views),
            ...(writes === undefined ? [] : ['create', 'delete', ...Object.keys(writes.ops)]),
        ].map(id => `${name}.${id}`)
    );
    const id = drawValue(draw, policy.subject) as number | string;
    const scope = draw.chance(0.4) ? ids : draw.some(ids, 0.8);
    return draw.pick<Principal>([
        { kind: 'user', id },
        { kind: 'user', id },
        { kind: 'delegated', user: id, agent: 'agent', scope },
        { kind: 'service', name: 'job', about: id, scope },
        { kind: 'unbounded-service', name: 'job', reason: 'migration', scope },
    ]);
};
