/* eslint-disable @typescript-eslint/no-magic-numbers -- Keys, and how often each part is drawn, out of 100 */
import type { Random } from '@leyman/seeded-random';
import type {
    FactType,
    PolicyDocument,
    Principal,
    ResourceDocument,
    Row,
    ScalarTypeName,
    World,
} from './lib/document.js';
import { PolicyDrawer } from './lib/policy.js';
import { baseOf, isNullable, Values } from './lib/values.js';

export type * from './lib/document.js';

/**
 * Values of a row's first key column that no row of a world has.
 */
const newKeys: Readonly<Record<ScalarTypeName, readonly unknown[]>> = {
    boolean: [],
    integer: [1000, 1001, 1002],
    string: ['n0', 'n1', 'n2'],
    timestamp: [3000, 3001, 3002],
};

const mostRows = 10;

/**
 * Draws one policy, and what a gate over it is given. All of it is valid, and made of the same few values, so that rows
 * often hold what rules, other rows and the principal do.
 */
export class PolicyGenerator {
    readonly #random: Random;
    readonly #values: Values;

    /**
     * @param random - decides every choice. The caller may go on drawing from it for choices of its own
     */
    public constructor(random: Random) {
        this.#random = random;
        this.#values = new Values(random);
    }

    /**
     * A policy whole: its columns, facts, resources, views and writes, with rules over them that type-check, and that
     * delegate to each other's views without going round.
     *
     * @returns the document, which `definePolicy` accepts. A resource's code rule, if it has one, is called `rule`
     */
    public policy(): PolicyDocument {
        const drawer = new PolicyDrawer(this.#random, this.#values);
        return drawer.draw();
    }

    public value(type: FactType): unknown {
        return this.#values.value(type);
    }

    public row(resource: ResourceDocument): Row {
        return Object.fromEntries(
            Object.entries(resource.columns).map(([column, type]) => [column, this.value(type)])
        );
    }

    /**
     * A row to create.
     *
     * @param resource - whose
     * @returns a row with a key that none of `world`'s rows has, unless that key is a boolean
     */
    public newRow(resource: ResourceDocument): Row {
        const row = this.row(resource);
        const [first] = resource.key as [string];
        const keys = newKeys[resource.columns[first] as ScalarTypeName];
        return keys.length === 0 ? row : { ...row, [first]: this.#random.pick(keys) };
    }

    /**
     * Some rows of each resource, and an answer for everything a loader can be asked about these rows and any other
     * that `row` and `newRow` draw.
     *
     * @param policy - what the world is for: the one drawn, or another valid one
     * @returns the rows, and the facts' values
     */
    public world({ facts, resources }: PolicyDocument): World {
        return {
            facts: Object.fromEntries(facts.map(({ name, type }) => [name, this.value(type)])),
            resources: Object.fromEntries(
                Object.entries(resources).map(([name, resource]) => [
                    name,
                    {
                        rows: this.#rows(resource),
                        facts: Object.fromEntries(
                            resource.facts.map(fact => [
                                fact.name,
                                this.#keys(resource, fact.key).map(key => ({
                                    key,
                                    value: this.value(fact.type),
                                })),
                            ])
                        ),
                    },
                ])
            ),
        };
    }

    /**
     * A principal of any kind, whose scope is all of the policy's views and write ops, or most of them.
     *
     * @param policy - what it may be scoped to
     * @returns who asks
     */
    public principal(policy: PolicyDocument): Principal {
        const random = this.#random;
        const all = Object.entries(policy.resources).flatMap(([name, { views, writes }]) =>
            [
                ...Object.keys(views),
                ...(writes === undefined ? [] : ['create', 'delete', ...Object.keys(writes.ops)]),
            ].map(id => `${name}.${id}`)
        );
        const id = this.value(policy.subject) as number | string;
        const scope = random.chance(40) ? all : random.some(all, 80);
        return random.pick<Principal>([
            { id, kind: 'user' },
            { id, kind: 'user' },
            { scope, kind: 'delegated', user: id, agent: 'agent' },
            { scope, kind: 'service', name: 'job', about: id },
            { scope, kind: 'unbounded-service', name: 'job', reason: 'reindex' },
        ]);
    }

    #rows(resource: ResourceDocument): readonly Row[] {
        const rows = this.#random.several(1, mostRows, () => this.row(resource));
        const byKey = new Map(
            rows.map(row => [JSON.stringify(resource.key.map(column => row[column])), row])
        );
        return byKey.values().toArray();
    }

    /**
     * Lists every key a fact can be asked for.
     *
     * @param resource - the fact's
     * @param columns - the fact's key
     * @returns each combination of the values that rows hold there
     */
    #keys(resource: ResourceDocument, columns: readonly string[]): readonly Row[] {
        let keys: readonly Row[] = [{}];
        for (const column of columns) {
            const type = resource.columns[column]!;
            const base = baseOf(type) as ScalarTypeName;
            const values = [
                ...this.#values.scalars(base),
                ...(isNullable(type) ? [null] : []),
                ...(column === resource.key[0] ? newKeys[base] : []),
            ];
            keys = keys.flatMap(key => values.map(value => ({ ...key, [column]: value })));
        }
        return keys;
    }
}
