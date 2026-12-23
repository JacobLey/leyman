import type {
    FactType,
    PolicyDocument,
    PolicyGenerator,
    Principal,
    ResourceDocument,
    Row,
} from '@leyman/lamassu-random-policies';
import type { Random } from '@leyman/seeded-random';
import type { ApplierInput, PageOrder } from 'lamassu';
import type { MemoryWorld } from 'lamassu/testing';
import { spoiled, spoiledWorld } from '#test/helpers/mistakes.js';

/**
 * Random cases, as SPEC.md section 11 writes them: a world of rows and facts, a principal, and the calls made on one
 * gate. A world may miss a source or an answer, or hold a value of the wrong type, so failures are compared too.
 */

/**
 * What a paging call's fetcher does.
 */
export type FetchBehavior = 'keys' | 'overfull' | 'repeat' | 'rows';

/**
 * A row that changes during a walk, from the fetcher's `fetch`-th call on.
 */
export interface FetchMove {
    readonly fetch: number;
    readonly key: Row;
    readonly set: Row;
}

export interface PagingCall {
    readonly call: 'countVisible' | 'page';
    readonly resource: string;
    readonly views: readonly string[];
    readonly optional?: readonly string[];
    readonly fetch: FetchBehavior;
    readonly moves: readonly FetchMove[];
    readonly limit?: number;
    readonly after?: Row;
    readonly order?: readonly PageOrder[];
    readonly batchSize: number;
    readonly maxFetches: number;
}

export interface ApplyCall {
    readonly call: 'apply';
    /**
     * What the applier returns for the write it is given.
     */
    readonly returns: (write: ApplierInput) => unknown;
}

export type GeneratedCall =
    | ApplyCall
    | PagingCall
    | {
          readonly call: 'authorize' | 'authorizeMany';
          readonly resource: string;
          readonly request: Row;
      }
    | {
          readonly call: 'countExact';
          readonly resource: string;
          readonly views: readonly string[];
          readonly count: number;
      }
    | {
          readonly call: 'explain' | 'filter' | 'fromCopies' | 'require';
          readonly resource: string;
          readonly rows: readonly Row[];
          readonly views: readonly string[];
          readonly optional?: readonly string[];
      }
    | {
          readonly call: 'fromKeys';
          readonly resource: string;
          readonly keys: readonly Row[];
          readonly views: readonly string[];
          readonly optional?: readonly string[];
          readonly mode: 'filter' | 'require';
      }
    | {
          readonly call: 'read';
          readonly resource: string;
          readonly key: Row;
          readonly views: readonly string[];
          readonly optional?: readonly string[];
      }
    | { readonly call: 'scope'; readonly resource: string; readonly views: readonly string[] };

export interface GeneratedCase {
    readonly world: MemoryWorld;
    readonly principal: Principal;
    readonly now: number;
    readonly calls: readonly GeneratedCall[];
}

const keyOf = (columns: readonly string[], row: Row): Row =>
    Object.fromEntries(columns.map(column => [column, row[column]]));

const uniqueBy = <T>(items: readonly T[], id: (item: T) => unknown): T[] => {
    const byId = new Map(items.map(item => [JSON.stringify(id(item)), item]));
    return byId.values().toArray();
};

/**
 * Returns the rows a write asks for, as a database would, now and then with one of them gone or with a column changed.
 *
 * @param random - decides which
 * @param columns - those a change may fall on
 * @param other - a row that holds what one is changed to
 * @returns a function from the write to the rows it left
 */
const randomApplier = (
    random: Random,
    columns: readonly string[],
    other: Row
): ApplyCall['returns'] => {
    const isGone = random.chance(20);
    const changed = random.chance(20) ? keyOf([random.pick(columns)], other) : {};
    return write => {
        const rows =
            write.kind === 'create'
                ? write.rows.map(({ row }) => row)
                : write.rows.map(row => ({ ...row.before, ...('set' in row && row.set) }));
        return rows.map((row, index) => (index === 0 && isGone ? null : { ...row, ...changed }));
    };
};

/**
 * Draws the calls on one resource, from what its rows and policy make worth asking.
 */
class CallDrawer {
    readonly #random: Random;
    readonly #generator: PolicyGenerator;
    readonly #resource: string;
    readonly #document: ResourceDocument;
    readonly #rows: readonly Row[];
    readonly #wrong: number;

    public constructor({
        random,
        generator,
        resource,
        document,
        rows,
        wrong,
    }: {
        readonly random: Random;
        readonly generator: PolicyGenerator;
        readonly resource: string;
        readonly document: ResourceDocument;
        readonly rows: readonly Row[];
        readonly wrong: number;
    }) {
        this.#random = random;
        this.#generator = generator;
        this.#resource = resource;
        this.#document = document;
        this.#rows = rows;
        this.#wrong = wrong;
    }

    public draw(): GeneratedCall[] {
        const draws: (() => GeneratedCall[])[] = [
            () => [this.#onRows()],
            () => [this.#onRows()],
            () => [this.#byKeys()],
            () => [{ call: 'scope', resource: this.#resource, views: this.#views().views }],
            () => [this.#paging()],
            () => [
                {
                    call: 'countExact',
                    resource: this.#resource,
                    views: this.#views().views,
                    count: this.#random.pick([0, 3, -1]),
                },
            ],
        ];
        const { writes } = this.#document;
        if (writes !== undefined) {
            const write = (): GeneratedCall[] => [
                this.#write(writes),
                ...this.#random.some<GeneratedCall>(
                    [
                        {
                            call: 'apply',
                            returns: randomApplier(
                                this.#random,
                                Object.keys(this.#document.columns),
                                this.#generator.row(this.#document)
                            ),
                        },
                    ],
                    60
                ),
            ];
            draws.push(write, write, write, write, write);
        }
        return this.#random.pick(draws)();
    }

    #value(type: FactType): unknown {
        return spoiled(this.#random, this.#wrong, this.#generator.value(type), type);
    }

    #newRow(): Row {
        const { columns } = this.#document;
        return Object.fromEntries(
            Object.entries(this.#generator.newRow(this.#document)).map(([column, value]) => [
                column,
                spoiled(this.#random, this.#wrong, value, columns[column]!),
            ])
        );
    }

    #views(): { readonly views: readonly string[]; readonly optional?: readonly string[] } {
        const all = this.#random.shuffle(Object.keys(this.#document.views));
        const required = 1 + this.#random.below(all.length);
        const optional = this.#random.some(all.slice(required), 40);
        return { views: all.slice(0, required), ...(optional.length > 0 && { optional }) };
    }

    #key(): Row {
        const { key } = this.#document;
        return keyOf(
            key,
            this.#random.chance(80)
                ? this.#random.pick(this.#rows)
                : this.#generator.row(this.#document)
        );
    }

    #keys(min = 0): readonly Row[] {
        const keys = this.#random.several(min, 3, () => this.#key());
        // A key given twice is an error
        return this.#random.chance(90) ? uniqueBy(keys, key => key) : keys;
    }

    #onRows(): GeneratedCall {
        return {
            call: this.#random.pick(['explain', 'filter', 'require', 'fromCopies'] as const),
            resource: this.#resource,
            rows: this.#random.some(this.#rows, 80),
            ...this.#views(),
        };
    }

    #byKeys(): GeneratedCall {
        const resource = this.#resource;
        return this.#random.chance(50)
            ? { call: 'read', resource, key: this.#key(), ...this.#views() }
            : {
                  call: 'fromKeys',
                  resource,
                  keys: this.#keys(),
                  ...this.#views(),
                  mode: this.#random.pick(['filter', 'require'] as const),
              };
    }

    #order(views: readonly string[]): PageOrder[] {
        const { columns, views: documents } = this.#document;
        const shown = [...new Set(views.flatMap(view => documents[view]!.columns))];
        // A column no required view shows can't order a page
        const orderable = (this.#random.chance(90) ? shown : Object.keys(columns)).filter(
            column => !columns[column]!.startsWith('set<')
        );
        return this.#random
            .shuffle(orderable)
            .slice(0, 1 + this.#random.below(2))
            .map(column => ({
                column,
                direction: this.#random.pick(['asc', 'desc'] as const),
                ...(columns[column]!.endsWith('?') && {
                    nulls: this.#random.pick(['first', 'last'] as const),
                }),
            }));
    }

    #moves(): FetchMove[] {
        const { key, columns } = this.#document;
        const set = Object.entries(columns)
            .filter(([column]) => !key.includes(column))
            .slice(0, 2)
            .map(([column, type]) => [column, this.#generator.value(type)] as const);
        return [
            {
                fetch: 1 + this.#random.below(3),
                key: keyOf(key, this.#random.pick(this.#rows)),
                set: Object.fromEntries(set),
            },
        ];
    }

    #paging(): PagingCall {
        const isPage = this.#random.chance(60);
        const views = this.#views();
        // An order or a move is only defined over rows whose values are of their types
        const isSound = this.#wrong === 0;
        const isOrdered = isPage && isSound && this.#random.chance(50);
        return {
            call: isPage ? 'page' : 'countVisible',
            resource: this.#resource,
            views: views.views,
            fetch: this.#random.pick([
                'rows',
                'rows',
                'rows',
                'keys',
                'keys',
                'repeat',
                'overfull',
            ]),
            moves: isSound && this.#random.chance(20) ? this.#moves() : [],
            batchSize: 1 + this.#random.below(3),
            maxFetches: 1 + this.#random.below(4),
            ...(isPage && { ...views, limit: 1 + this.#random.below(3) }),
            ...(isOrdered && { order: this.#order(views.views) }),
            ...(!isOrdered && this.#random.chance(20) && { after: this.#key() }),
        };
    }

    #update(
        writes: NonNullable<ResourceDocument['writes']>
    ): { readonly op: string; readonly patch: Row } | undefined {
        const names = Object.keys(writes.ops);
        if (names.length === 0) {
            return undefined;
        }
        const op = this.#random.pick(names);
        const groups = writes.ops[op]!.groups.map(name => writes.groups[name]!);
        const changes = this.#random
            .shuffle(groups.flatMap(group => group.columns.map(column => ({ column, group }))))
            .slice(0, 1 + this.#random.below(3))
            .map(({ column, group }) => [
                column,
                'transitions' in group && this.#random.chance(70)
                    ? this.#random.pick(group.transitions).to
                    : this.#value(this.#document.columns[column]!),
            ]);
        return { op, patch: Object.fromEntries(changes) as Row };
    }

    #write(writes: NonNullable<ResourceDocument['writes']>): GeneratedCall {
        const random = this.#random;
        const resource = this.#resource;
        const row = () => this.#newRow();
        const views = () => (random.chance(70) ? { views: [] } : this.#views());
        const mode = () => random.pick(['all-or-nothing', 'permitted-only']);
        const one = (request: Row): GeneratedCall => ({ resource, request, call: 'authorize' });
        const many = (request: Row): GeneratedCall => ({
            resource,
            call: 'authorizeMany',
            request: { ...request, mode: mode() },
        });
        const draws = [
            () => one({ op: 'create', row: row(), ...views() }),
            () => one({ op: 'delete', key: this.#key() }),
            () => many({ op: 'delete', keys: this.#keys(1) }),
            () => many({ op: 'create', rows: random.several(1, 3, row), ...views() }),
        ];
        const update = this.#update(writes);
        if (update !== undefined) {
            draws.push(
                () => one({ ...update, key: this.#key(), ...views() }),
                () => one({ ...update, key: this.#key(), ...views() }),
                () => many({ ...update, keys: this.#keys(1), ...views() })
            );
            if (writes.upsert !== undefined) {
                draws.push(() =>
                    one({
                        op: 'upsert',
                        row: { ...row(), ...this.#key() },
                        onConflict: update,
                        ...views(),
                    })
                );
            }
        }
        return random.pick(draws)();
    }
}

/**
 * Draws a case on a policy.
 *
 * @param random - decides the calls, and what goes wrong
 * @param generator - drew the policy
 * @param policy - what the calls are made on: a document `definePolicy` accepts
 * @returns the world, principal and calls
 */
export const randomCase = (
    random: Random,
    generator: PolicyGenerator,
    policy: PolicyDocument
): GeneratedCase => {
    const wrong = random.chance(30) ? 4 : 0;
    const whole = generator.world(policy);
    const world = spoiledWorld(random, whole, { policy, wrong });
    const drawers = Object.entries(policy.resources).map(
        ([resource, document]) =>
            new CallDrawer({
                random,
                generator,
                resource,
                document,
                wrong,
                rows: world.resources?.[resource]?.rows ?? whole.resources[resource]!.rows,
            })
    );
    return {
        world,
        principal: generator.principal(policy),
        now: generator.value('timestamp') as number,
        // A mistake may leave a valid policy with no resources
        calls:
            drawers.length === 0
                ? []
                : random.several(4, 10, () => random.pick(drawers).draw()).flat(),
    };
};
