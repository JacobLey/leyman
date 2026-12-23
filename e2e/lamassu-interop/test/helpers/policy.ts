import type {
    Condition,
    FactType,
    Operand,
    PolicyDocument,
    ResourceDocument,
    RowFactDocument,
    RuleDocument,
    ValueTypeName,
    ViewDocument,
    ViewerFactDocument,
} from 'lamassu';
import type { Draw } from '#test/helpers/draw.js';
import {
    baseType,
    isNullable,
    isSet,
    randomFactType,
    randomScalar,
    randomType,
} from '#test/helpers/values.js';

/**
 * Random policies: up to three resources, each of which may refer to the ones before it and to itself, with facts, a
 * code rule, views that delegate to each other, and writes. A few are wrong on purpose, as both implementations must
 * refuse the same documents, at the same place.
 */

type Writes = NonNullable<ResourceDocument['writes']>;
type RuleSet = Writes['update'];
type Group = Writes['groups'][string];
type Columns = Readonly<Record<string, ValueTypeName>>;

/**
 * What a code rule does: the behaviors the test vectors define (SPEC.md section 11), which both harnesses provide.
 */
export type CodeBehavior = 'even' | 'fact' | 'throw';

/**
 * A policy's code rules, by resource then name.
 */
export type CodeMap = Readonly<Record<string, Readonly<Record<string, CodeBehavior>>>>;

export interface GeneratedPolicy {
    readonly document: PolicyDocument;
    readonly code: CodeMap;
}

/**
 * Columns that hold the key of a row of a resource.
 */
interface Reference {
    readonly resource: string;
    readonly via: readonly string[];
}

/**
 * What the rules of a resource can read.
 */
interface Readable {
    readonly columns: Columns;
    readonly facts: readonly { readonly name: string; readonly type: FactType }[];
    readonly subject: PolicyDocument['subject'];
    /**
     * The delegations a rule may make: to views declared before the one it is in.
     */
    readonly delegations: readonly Condition[];
    readonly hasCode: boolean;
    /**
     * Whether a rule sees the row an update would leave, beside the one there is.
     */
    readonly seesChange: boolean;
}

interface TypedOperand {
    readonly operand: Operand;
    readonly type: ValueTypeName;
}

const operandsOf = ({ columns, facts, subject, seesChange }: Readable): TypedOperand[] => [
    ...Object.entries(columns).flatMap(([column, type]) => [
        { operand: { column }, type },
        ...(seesChange ? [{ operand: { after: column }, type }] : []),
    ]),
    ...facts.flatMap(({ name, type }) =>
        typeof type === 'object'
            ? Object.entries(type.fields).map(([field, fieldType]) => ({
                  operand: { fact: name, field },
                  type: fieldType,
              }))
            : { operand: { fact: name }, type }
    ),
    { operand: { context: 'now' }, type: 'timestamp' },
    { operand: { context: 'subject' }, type: subject },
];

const randomLiteral = (draw: Draw, type: ValueTypeName): Operand => ({
    literal: isSet(type)
        ? ([...new Set(draw.list(3, () => randomScalar(draw, type)))] as string[])
        : randomScalar(draw, type),
});

const randomOperand = (draw: Draw, readable: Readable, type: ValueTypeName): Operand => {
    const fitting = operandsOf(readable).filter(typed => baseType(typed.type) === type);
    return fitting.length === 0 || draw.chance(30)
        ? randomLiteral(draw, type)
        : draw.pick(fitting).operand;
};

const randomComparison = (draw: Draw, readable: Readable): Condition => {
    const pair = (left: ValueTypeName, right: ValueTypeName): readonly [Operand, Operand] => [
        randomOperand(draw, readable, left),
        randomOperand(draw, readable, right),
    ];
    const element = draw.pick(['string', 'integer'] as const);
    const same = draw.pick(['string', 'integer', 'boolean', 'timestamp'] as const);
    const ordered = draw.pick(['integer', 'timestamp'] as const);
    return draw.pick<() => Condition>([
        () => ({ eq: pair(same, same) }),
        () => ({ eq: pair(same, same) }),
        () => ({ ne: pair(same, same) }),
        () => ({ lt: pair(ordered, ordered) }),
        () => ({ le: pair(ordered, ordered) }),
        () => ({ gt: pair(ordered, ordered) }),
        () => ({ ge: pair(ordered, ordered) }),
        () => ({ in: pair(element, `set<${element}>`) }),
        () => ({ in: pair(element, `set<${element}>`) }),
        () => ({ intersects: pair(`set<${element}>`, `set<${element}>`) }),
    ])();
};

const randomLeaf = (draw: Draw, readable: Readable): Condition => {
    if (draw.chance(4)) {
        return { const: draw.chance(50) };
    }
    const nullable: Operand[] = [
        ...operandsOf(readable)
            .filter(({ type }) => isNullable(type))
            .map(({ operand }) => operand),
        ...readable.facts
            .filter(({ type }) => typeof type === 'object' && type.nullable)
            .map(({ name }) => ({ fact: name })),
    ];
    if (nullable.length > 0 && draw.chance(7)) {
        return { isNull: draw.pick(nullable) };
    }
    if (readable.hasCode && draw.chance(5)) {
        return { code: 'rule' };
    }
    if (readable.delegations.length > 0 && draw.chance(25)) {
        return draw.pick(readable.delegations);
    }
    return randomComparison(draw, readable);
};

const randomCondition = (draw: Draw, readable: Readable, depth = 0): Condition => {
    if (depth > 3 || draw.chance(60)) {
        return randomLeaf(draw, readable);
    }
    const part = () => randomCondition(draw, readable, depth + 1);
    return draw.pick<() => Condition>([
        () => ({ not: part() }),
        () => ({ and: draw.list(3, part, 1) }),
        () => ({ or: draw.list(3, part, 1) }),
    ])();
};

const randomRules = (
    draw: Draw,
    readable: Readable,
    name: string,
    max: number
): readonly RuleDocument[] =>
    draw.list(max, index => ({
        name: `${name}${index}`,
        condition: randomCondition(draw, readable),
        ...(draw.chance(20) && { reason: `why-${index}` }),
    }));

const randomRuleSet = (draw: Draw, readable: Readable): RuleSet => ({
    allow: draw.chance(40)
        ? [{ name: 'always', condition: { const: true } }]
        : randomRules(draw, readable, 'allow', 2),
    deny: draw.chance(60) ? [] : randomRules(draw, readable, 'deny', 1),
});

/**
 * Declares a row fact, often one read from a relation, which only a set, a boolean and a nullable record can be: what a
 * scope makes of a fact depends on it.
 *
 * @param draw - the random source
 * @param name - what to call it
 * @param resource - the resource's key and columns
 * @param resource.key - its key columns
 * @param resource.columns - its columns
 * @returns the declaration
 */
const randomRowFact = (
    draw: Draw,
    name: string,
    { key, columns }: { readonly key: readonly string[]; readonly columns: Columns }
): RowFactDocument => {
    const scalars = Object.keys(columns).filter(column => !isSet(columns[column]!));
    const type = draw.chance(50)
        ? draw.pick(['boolean', 'boolean', 'set<string>', 'set<integer>'] as const)
        : randomFactType(draw);
    const isRelational =
        typeof type === 'object'
            ? type.nullable
            : type === 'boolean' || type === 'set<integer>' || type === 'set<string>';
    return {
        name,
        key: draw.chance(70) ? key : draw.shuffle(scalars).slice(0, draw.upTo(2, 1)),
        type,
        ...(isRelational &&
            draw.chance(60) && { relation: draw.pick(['key', 'keyAndSubject'] as const) }),
    };
};

const randomTransitions = (draw: Draw, column: string, readable: Readable): Group => {
    const type = readable.columns[column]!;
    const pairs = new Map(
        draw
            .list(4, () => [randomScalar(draw, type), randomScalar(draw, type)] as const, 1)
            .filter(([from, to]) => from !== to)
            .map(pair => [JSON.stringify(pair), pair])
    );
    return pairs.size === 0
        ? { columns: [column], rules: randomRuleSet(draw, readable) }
        : {
              columns: [column],
              transitions: Array.from(pairs.values(), ([from, to]) => ({
                  from,
                  to,
                  rules: randomRuleSet(draw, readable),
              })),
          };
};

/**
 * Splits the columns an update may change into groups.
 *
 * @param draw - the random source
 * @param columns - the columns that aren't immutable
 * @param readable - what the groups' rules can read
 * @returns the groups, by name
 */
const randomGroups = (
    draw: Draw,
    columns: readonly string[],
    readable: Readable
): Readonly<Record<string, Group>> => {
    const sees = { ...readable, seesChange: true };
    const shuffled = draw.shuffle(columns);
    const groups: Group[] = [];
    let at = 0;
    while (at < shuffled.length) {
        const first = shuffled[at]!;
        const type = readable.columns[first]!;
        const canTransition = !isSet(type) && !isNullable(type) && type !== 'timestamp';
        if (canTransition && draw.chance(35)) {
            at += 1;
            groups.push(randomTransitions(draw, first, sees));
            continue;
        }
        const members = shuffled.slice(at, at + draw.upTo(3, 1));
        at += members.length;
        groups.push(
            draw.chance(50)
                ? {
                      columns: members,
                      leave: randomRuleSet(draw, readable),
                      enter: randomRuleSet(draw, readable),
                  }
                : { columns: members, rules: randomRuleSet(draw, sees) }
        );
    }
    return Object.fromEntries(groups.map((group, index) => [`g${index}`, group]));
};

const randomWrites = (
    draw: Draw,
    resource: Pick<ResourceDocument, 'immutable' | 'key' | 'views'>,
    references: readonly Reference[],
    readable: Readable
): Writes => {
    const views = Object.keys(resource.views);
    const after = (): Writes['create']['after'] =>
        draw.chance(60) ? { keepsVisible: draw.pick(views) } : { mayLoseVisibility: 'handed off' };
    const fixed = new Set([...resource.key, ...resource.immutable]);
    const groups = randomGroups(
        draw,
        Object.keys(readable.columns).filter(column => !fixed.has(column)),
        readable
    );
    const names = Object.keys(groups);
    // The last op has every group, since each must be in one
    const ops =
        names.length === 0
            ? []
            : [
                  ...draw.list(2, () => draw.shuffle(names).slice(0, draw.upTo(names.length, 1))),
                  names,
              ];
    const referring = new Set(references.flatMap(({ via }) => via));
    const scoping = draw.chance(30) ? resource.key : [];
    return {
        target: draw.pick(views),
        references: Object.fromEntries(
            [...[...referring].filter(column => !resource.key.includes(column)), ...scoping].map(
                column => [column, randomRuleSet(draw, readable)]
            )
        ),
        groups,
        create: { rules: randomRuleSet(draw, readable), after: after() },
        update: randomRuleSet(draw, { ...readable, seesChange: true }),
        delete: randomRuleSet(draw, readable),
        ops: Object.fromEntries(
            ops.map((members, index) => [`op${index}`, { groups: members, after: after() }])
        ),
        ...(scoping.length > 0 && draw.chance(80) && { upsert: { scopedBy: draw.pick(scoping) } }),
    };
};

/**
 * Draws a resource that may refer to the ones before it, and to itself.
 *
 * @param draw - the random source
 * @param name - what to call it
 * @param policy - what is drawn of the policy so far
 * @param policy.subject - the subject's type
 * @param policy.facts - the viewer facts
 * @param policy.resources - the resources before it
 * @returns its declarations, views and writes
 */
const randomResource = (
    draw: Draw,
    name: string,
    { subject, facts, resources }: Omit<PolicyDocument, 'lamassu'>
): ResourceDocument => {
    const key = draw.chance(30) ? ['k0', 'k1'] : ['k0'];
    const columns: Record<string, ValueTypeName> = Object.fromEntries(
        key.map(column => [column, draw.pick(['string', 'integer'] as const)])
    );
    const keysOf: Readonly<Record<string, ValueTypeName[]>> = {
        ...Object.fromEntries(
            Object.entries(resources).map(([other, document]) => [
                other,
                document.key.map(column => document.columns[column]!),
            ])
        ),
        [name]: Object.values(columns),
    };
    const references = draw.some(Object.keys(keysOf), 70).map(
        (other): Reference => ({
            resource: other,
            via: keysOf[other]!.map((type, index) => {
                const column = `${other}${index}`;
                columns[column] = draw.chance(40) ? (`${type}?` as ValueTypeName) : type;
                return column;
            }),
        })
    );
    const others = draw.list(5, () => randomType(draw), 1);
    for (const [index, type] of others.entries()) {
        columns[`c${index}`] = type;
    }
    const all = Object.keys(columns);
    const rowFacts = draw.list(3, index => randomRowFact(draw, `row${index}`, { key, columns }));
    const readableFacts = [...facts, ...rowFacts];
    const code = draw.chance(35)
        ? [
              {
                  name: 'rule',
                  columns: draw.shuffle(draw.some(all, 40)),
                  facts: draw.some(readableFacts, 30).map(fact => fact.name),
              },
          ]
        : [];
    const views: Record<string, ViewDocument> = {};
    const delegations = references
        .filter(({ resource }) => resource !== name)
        .flatMap(({ resource, via }) =>
            Object.keys(resources[resource]!.views).map(
                (view): Condition => ({ visible: { view: `${resource}.${view}`, via } })
            )
        );
    const readable: Readable = {
        columns,
        subject,
        delegations,
        facts: readableFacts,
        hasCode: code.length > 0,
        seesChange: false,
    };
    const names = ['base', 'more', 'full'].slice(0, draw.upTo(3, 1));
    for (const view of names) {
        views[view] = {
            columns: draw.shuffle([...new Set([...key, ...draw.some(all, 60)])]),
            allow: randomRules(draw, readable, 'allow', 3),
            deny: randomRules(draw, readable, 'deny', 2),
            boundary: randomRules(draw, readable, 'boundary', 2),
        };
        delegations.push(
            { visible: { view: `${name}.${view}`, via: key } },
            ...references
                .filter(({ resource }) => resource === name)
                .map(({ via }) => ({ visible: { view: `${name}.${view}`, via } }))
        );
    }
    const immutable = draw.some(
        all.filter(column => !key.includes(column)),
        20
    );
    return {
        key,
        columns,
        immutable,
        code,
        views,
        facts: rowFacts,
        ...(draw.chance(75) && {
            writes: randomWrites(draw, { key, immutable, views }, references, readable),
        }),
    };
};

type Container = Record<string, unknown>;

const containersIn = (value: unknown): Container[] =>
    typeof value === 'object' && value !== null
        ? [value as Container, ...Object.values(value).flatMap(inner => containersIn(inner))]
        : [];

/**
 * Breaks a policy in one place: drops, renames or replaces a member, or copies one part over another.
 *
 * @param draw - the random source
 * @param document - a valid policy
 * @returns a copy with the change, which may still be a valid policy
 */
const withMistake = (draw: Draw, document: PolicyDocument): PolicyDocument => {
    const broken = structuredClone(document);
    const containers = containersIn(broken).filter(container => Object.keys(container).length > 0);
    const container = draw.pick(containers);
    const member = draw.pick(Object.keys(container));
    const other = draw.pick(containers);
    draw.pick([
        () => {
            Reflect.deleteProperty(container, member);
        },
        () => {
            container[member] = draw.pick([null, 1, 1.5, 'x', '', true, [], {}]);
        },
        () => {
            container.unknown = container[member];
        },
        () => {
            container[member] = structuredClone(other[draw.pick(Object.keys(other))]);
        },
    ])();
    // A deleted item leaves a hole in an array, which JSON has as null
    // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is deliberate: the policy is what the file will hold
    return JSON.parse(JSON.stringify(broken)) as PolicyDocument;
};

/**
 * Draws a policy.
 *
 * @param draw - the random source
 * @returns the policy document and what its code rules do
 */
export const randomPolicy = (draw: Draw): GeneratedPolicy => {
    const facts = draw.list(
        3,
        (index): ViewerFactDocument => ({ name: `viewer${index}`, type: randomFactType(draw) })
    );
    const subject = draw.pick(['string', 'integer'] as const);
    const resources: Record<string, ResourceDocument> = {};
    const names = ['one', 'two', 'three'].slice(0, draw.upTo(3, 1));
    for (const name of names) {
        resources[name] = randomResource(draw, name, { subject, facts, resources });
    }
    const document: PolicyDocument = { lamassu: '0.3', subject, facts, resources };
    return {
        document: draw.chance(10) ? withMistake(draw, document) : document,
        code: Object.fromEntries(
            Object.entries(resources)
                .filter(([, { code }]) => code.length > 0)
                .map(([name]) => [
                    name,
                    { rule: draw.pick(['even', 'even', 'fact', 'fact', 'throw'] as const) },
                ])
        ),
    };
};
