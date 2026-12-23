/* eslint-disable @typescript-eslint/no-magic-numbers -- How often each part is drawn, out of 100, and how many there are */
import type { Random } from '@leyman/seeded-random';
import type { RuleContext, Schema } from './conditions.js';
import type {
    AfterDocument,
    FactType,
    GroupDocument,
    PolicyDocument,
    RecordType,
    ResourceDocument,
    RowFactDocument,
    RuleDocument,
    RuleSetDocument,
    ScalarTypeName,
    ValueTypeName,
    ViewDocument,
    WritesDocument,
} from './document.js';
import type { Values } from './values.js';
import { baseTypes, Conditions } from './conditions.js';
import { baseOf, elementOf } from './values.js';

// Some of these are names that every object inherits, which a lookup by name must not find there
const resourceNames = ['item', 'constructor', 'toString'];
const viewNames = ['v1', 'v2', 'v3'];
const viewerFactNames = ['viewer', 'valueOf', 'other'];
const rowFactNames = ['fact1', 'fact2', 'propertyIsEnumerable'];
const fieldNames = ['f1', 'hasOwnProperty', 'f3'];

type Resource = Schema['resources'][string];

/**
 * Draws a policy: first everything its rules read, then the views' rules, each of which may delegate to the views drawn
 * before it, and last the writes.
 */
export class PolicyDrawer {
    readonly #random: Random;
    readonly #values: Values;

    public constructor(random: Random, values: Values) {
        this.#random = random;
        this.#values = values;
    }

    public draw(): PolicyDocument {
        const random = this.#random;
        const schema = this.#schema();
        const conditions = new Conditions(random, this.#values, schema);
        const views = this.#views(schema, conditions);
        const resources = Object.entries(schema.resources).map(
            ([name, resource]): [string, ResourceDocument] => [
                name,
                {
                    ...resource,
                    views: views[name]!,
                    ...(random.chance(75) && {
                        writes: this.#writes(name, resource, Object.keys(views[name]!), conditions),
                    }),
                },
            ]
        );
        return {
            lamassu: '0.3',
            subject: schema.subject,
            facts: schema.facts,
            resources: Object.fromEntries(resources),
        };
    }

    #type(nullable: number): ValueTypeName {
        const type = this.#random.pick(baseTypes);
        return this.#random.chance(nullable) ? `${type}?` : type;
    }

    #factType(): FactType {
        const random = this.#random;
        const record = (): RecordType => ({
            fields: Object.fromEntries(
                fieldNames
                    .slice(0, 1 + random.below(fieldNames.length))
                    .map(field => [field, this.#type(40)])
            ),
            nullable: random.chance(60),
        });
        return random.pick<() => FactType>([
            () => 'boolean',
            () => 'boolean',
            () => 'boolean',
            () => this.#type(30),
            () => this.#type(30),
            record,
        ])();
    }

    #rowFact(name: string, { key, columns }: Pick<Resource, 'columns' | 'key'>): RowFactDocument {
        const random = this.#random;
        const type = this.#factType();
        const scalars = Object.keys(columns).filter(
            column => elementOf(baseOf(columns[column]!)) === null
        );
        // The types a relation can have
        const isRelational =
            typeof type === 'string'
                ? type === 'boolean' || type === 'set<integer>' || type === 'set<string>'
                : type.nullable;
        return {
            name,
            type,
            key: random.chance(40) ? key : random.shuffle(scalars).slice(0, 1 + random.below(2)),
            ...(isRelational &&
                random.chance(80) && { relation: random.pick(['key', 'keyAndSubject'] as const) }),
        };
    }

    #resource(viewerFacts: PolicyDocument['facts']): Resource {
        const random = this.#random;
        const key = random.chance(40) ? ['k1', 'k2'] : ['k1'];
        const columns: Readonly<Record<string, ValueTypeName>> = {
            ...Object.fromEntries(
                key.map(column => [column, random.pick(['string', 'integer'] as const)])
            ),
            // Of each type a key may have, nullable and not, for rows to point at each other by
            name: 'string',
            count: 'integer',
            ref: 'string?',
            number: 'integer?',
            isPrototypeOf: this.#type(40),
            extra: this.#type(40),
        };
        const all = Object.keys(columns);
        const facts = random
            .some(rowFactNames, 85)
            .map(name => this.#rowFact(name, { key, columns }));
        return {
            key,
            columns,
            facts,
            // Now and then a row can't be changed at all
            immutable: random.chance(5) ? all : random.some(all, 40),
            code: random.chance(35)
                ? [
                      {
                          name: 'rule',
                          columns: random.shuffle(random.some(all, 30)),
                          facts: random
                              .some([...viewerFacts, ...facts], 30)
                              .map(({ name }) => name),
                      },
                  ]
                : [],
        };
    }

    #schema(): Schema {
        const random = this.#random;
        const facts = random
            .some(viewerFactNames, 85)
            .map(name => ({ name, type: this.#factType() }));
        return {
            facts,
            subject: random.pick(['string', 'integer'] as const),
            resources: Object.fromEntries(
                resourceNames
                    .slice(0, 1 + random.below(resourceNames.length))
                    .map(name => [name, this.#resource(facts)])
            ),
        };
    }

    #views(
        schema: Schema,
        conditions: Conditions
    ): Readonly<Record<string, Readonly<Record<string, ViewDocument>>>> {
        const random = this.#random;
        const views: Record<string, Record<string, ViewDocument>> = {};
        const all = Object.keys(schema.resources).flatMap(resource => {
            views[resource] = {};
            return viewNames
                .slice(0, 1 + random.below(viewNames.length))
                .map(view => ({ resource, view }));
        });
        for (const { resource, view } of random.shuffle(all)) {
            const { key, columns } = schema.resources[resource]!;
            const others = Object.keys(columns).filter(column => !key.includes(column));
            // A rule that is a single test, so that most views let something through
            const last = (): RuleDocument[] =>
                random.chance(85)
                    ? [{ name: 'last', condition: conditions.condition({ resource }, 0) }]
                    : [];
            views[resource]![view] = {
                columns: random.shuffle([...key, ...random.some(others, 50)]),
                allow: [...conditions.rules({ resource }, 'allow', 3, 2), ...last()],
                deny: conditions.rules({ resource }, 'deny', 2, 1),
                boundary: [...conditions.rules({ resource }, 'boundary', 2, 2), ...last()],
            };
            conditions.allowDelegation(resource, view);
        }
        return views;
    }

    #ruleSet(conditions: Conditions, context: RuleContext): RuleSetDocument {
        return {
            // Often one that always holds, as a write needs several rule sets to
            allow: this.#random.chance(40)
                ? [{ name: 'always', condition: { const: true } }]
                : conditions.rules(context, 'allow', 3, 2),
            deny: conditions.rules(context, 'deny', 1, 1),
        };
    }

    #group(columns: readonly string[], conditions: Conditions, resource: string): GroupDocument {
        const ruleSet = (): RuleSetDocument => this.#ruleSet(conditions, { resource });
        return this.#random.chance(50)
            ? { columns, leave: ruleSet(), enter: ruleSet() }
            : { columns, rules: this.#ruleSet(conditions, { resource, seesChange: true }) };
    }

    #transitions(
        column: string,
        type: ScalarTypeName,
        conditions: Conditions,
        resource: string
    ): GroupDocument {
        const random = this.#random;
        const values = this.#values.scalars(type);
        const steps = values.flatMap(from =>
            values.filter(to => to !== from).map(to => ({ from, to }))
        );
        return {
            columns: [column],
            transitions: random
                .shuffle(steps)
                .slice(0, 1 + random.below(steps.length))
                .map(step => ({
                    ...step,
                    rules: this.#ruleSet(conditions, { resource, seesChange: true }),
                })),
        };
    }

    /**
     * Splits the columns an update may change into groups.
     *
     * @param name - the resource's
     * @param resource - its columns
     * @param conditions - draws the groups' rules
     * @returns the groups, by name
     */
    #groups(
        name: string,
        { columns, immutable, key }: Resource,
        conditions: Conditions
    ): Readonly<Record<string, GroupDocument>> {
        const random = this.#random;
        const groups: GroupDocument[] = [];
        let left = random.shuffle(
            Object.keys(columns).filter(
                column => !immutable.includes(column) && !key.includes(column)
            )
        );
        while (left.length > 0) {
            const [first] = left as [string];
            const type = columns[first]!;
            const isStepped =
                (type === 'string' || type === 'integer' || type === 'boolean') &&
                random.chance(40);
            const members = isStepped ? [first] : left.slice(0, 1 + random.below(3));
            groups.push(
                isStepped
                    ? this.#transitions(first, type, conditions, name)
                    : this.#group(members, conditions, name)
            );
            left = left.slice(members.length);
        }
        return Object.fromEntries(groups.map((group, index) => [`group${index}`, group]));
    }

    #writes(
        name: string,
        resource: Resource,
        views: readonly string[],
        conditions: Conditions
    ): WritesDocument {
        const random = this.#random;
        const ruleSet = (): RuleSetDocument => this.#ruleSet(conditions, { resource: name });
        const after = (): AfterDocument =>
            random.chance(60)
                ? { keepsVisible: random.pick(views) }
                : { mayLoseVisibility: 'handed-off' };
        const groups = this.#groups(name, resource, conditions);
        const groupNames = Object.keys(groups);
        // Each group must be in an op, so one has them all
        const ops =
            groupNames.length === 0
                ? []
                : [
                      groupNames,
                      ...random.several(0, 2, () =>
                          random.shuffle(groupNames).slice(0, 1 + random.below(groupNames.length))
                      ),
                  ];
        const references = random.some(['ref', 'number', ...resource.key], 40);
        const scoping = references.filter(column => resource.key.includes(column));
        return {
            groups,
            target: random.pick(views),
            references: Object.fromEntries(references.map(column => [column, ruleSet()])),
            create: { rules: ruleSet(), after: after() },
            update: this.#ruleSet(conditions, { resource: name, seesChange: true }),
            delete: ruleSet(),
            ops: Object.fromEntries(
                ops.map((members, index) => [`op${index}`, { groups: members, after: after() }])
            ),
            ...(scoping.length > 0 &&
                random.chance(80) && { upsert: { scopedBy: random.pick(scoping) } }),
        };
    }
}
