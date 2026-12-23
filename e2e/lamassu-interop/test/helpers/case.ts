import type { ApplierInput, PageOrder, PolicyDocument, Principal, ResourceDocument } from 'lamassu';
import type { MemoryWorld } from 'lamassu/testing';
import type { Draw } from '#test/helpers/draw.js';
import type { GeneratedPolicy } from '#test/helpers/policy.js';
import type { Row } from '#test/helpers/values.js';
import { isNullable, isSet, randomValue } from '#test/helpers/values.js';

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

const randomRow = (draw: Draw, resource: ResourceDocument, wrong = 0): Row =>
    Object.fromEntries(
        Object.entries(resource.columns).map(([column, type]) => [
            column,
            randomValue(draw, type, wrong),
        ])
    );

type ResourceWorld = NonNullable<MemoryWorld['resources']>[string];

/**
 * Draws a resource's rows and the answers of its facts' loaders, for keys the rows have and some others. Keys are always
 * of their columns' types, as `memorySources` takes no world without.
 *
 * @param draw - the random source
 * @param resource - its declaration
 * @param wrong - how often a value is of the wrong type, or an answer is missing, out of 100
 * @returns the rows and facts
 */
const randomResourceWorld = (
    draw: Draw,
    resource: ResourceDocument,
    wrong: number
): Required<ResourceWorld> => {
    const rows = uniqueBy(
        draw.list(5, () => randomRow(draw, resource), 1),
        row => keyOf(resource.key, row)
    );
    const facts = draw.some(resource.facts, 94).map(({ name, key, type }) => {
        const keys = uniqueBy(
            [...rows, ...draw.list(3, () => randomRow(draw, resource))].map(row => keyOf(key, row)),
            each => each
        ).filter(each => !Object.values(each).includes(null));
        const answers = draw
            .some(keys, 100 - wrong)
            .map(each => ({ key: each, value: randomValue(draw, type, wrong) }));
        return [name, answers] as const;
    });
    return {
        rows:
            wrong === 0
                ? rows
                : rows.map(row => ({
                      ...randomRow(draw, resource, wrong),
                      ...keyOf(resource.key, row),
                  })),
        facts: Object.fromEntries(facts),
    };
};

const randomPrincipal = (draw: Draw, document: PolicyDocument): Principal => {
    const subject = document.subject === 'string' ? draw.pick(['a', 'b', 'c']) : draw.upTo(2);
    const scope = draw.some(
        Object.entries(document.resources).flatMap(([name, { views }]) =>
            Object.keys(views).map(view => `${name}.${view}`)
        ),
        75
    );
    return draw.pick<Principal>([
        { kind: 'user', id: subject },
        { kind: 'user', id: subject },
        { kind: 'delegated', user: subject, agent: 'agent', scope },
        { kind: 'service', name: 'service', about: subject, scope },
        { kind: 'unbounded-service', name: 'service', reason: 'reindex', scope },
    ]);
};

/**
 * Returns the rows a write asks for, as a database would, now and then with one of them gone or with a column changed.
 *
 * @param draw - the random source
 * @param resource - declares the columns a change may fall on
 * @returns a function from the write to the rows it left
 */
const randomApplier = (draw: Draw, resource: ResourceDocument): ApplyCall['returns'] => {
    const isGone = draw.chance(10);
    const changed = draw.chance(20)
        ? keyOf([draw.pick(Object.keys(resource.columns))], randomRow(draw, resource))
        : {};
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
    readonly #draw: Draw;
    readonly #resource: string;
    readonly #document: ResourceDocument;
    readonly #rows: readonly Row[];
    readonly #wrong: number;

    public constructor(
        draw: Draw,
        {
            resource,
            document,
            rows,
            wrong,
        }: {
            readonly resource: string;
            readonly document: ResourceDocument;
            readonly rows: readonly Row[];
            readonly wrong: number;
        }
    ) {
        this.#draw = draw;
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
                    count: this.#draw.pick([0, 3, -1]),
                },
            ],
        ];
        const { writes } = this.#document;
        if (writes !== undefined) {
            const write = (): GeneratedCall[] => [
                this.#write(writes),
                ...this.#draw.some<GeneratedCall>(
                    [{ call: 'apply', returns: randomApplier(this.#draw, this.#document) }],
                    40
                ),
            ];
            draws.push(write, write, write, write, write);
        }
        return this.#draw.pick(draws)();
    }

    #views(): { readonly views: readonly string[]; readonly optional?: readonly string[] } {
        const all = this.#draw.shuffle(Object.keys(this.#document.views));
        const required = this.#draw.upTo(all.length, 1);
        const optional = this.#draw.some(all.slice(required), 40);
        return { views: all.slice(0, required), ...(optional.length > 0 && { optional }) };
    }

    #key(): Row {
        const { key } = this.#document;
        return keyOf(
            key,
            this.#draw.chance(80)
                ? this.#draw.pick(this.#rows)
                : randomRow(this.#draw, this.#document)
        );
    }

    #keys(min = 0): readonly Row[] {
        const keys = this.#draw.list(3, () => this.#key(), min);
        // A key given twice is an error
        return this.#draw.chance(90) ? uniqueBy(keys, key => key) : keys;
    }

    #onRows(): GeneratedCall {
        return {
            call: this.#draw.pick(['explain', 'filter', 'require', 'fromCopies'] as const),
            resource: this.#resource,
            rows: this.#draw.some(this.#rows, 80),
            ...this.#views(),
        };
    }

    #byKeys(): GeneratedCall {
        const resource = this.#resource;
        return this.#draw.chance(50)
            ? { call: 'read', resource, key: this.#key(), ...this.#views() }
            : {
                  call: 'fromKeys',
                  resource,
                  keys: this.#keys(),
                  ...this.#views(),
                  mode: this.#draw.pick(['filter', 'require'] as const),
              };
    }

    #order(views: readonly string[]): PageOrder[] {
        const { columns, views: documents } = this.#document;
        const shown = [...new Set(views.flatMap(view => documents[view]!.columns))];
        // A column no required view shows can't order a page
        const orderable = (this.#draw.chance(90) ? shown : Object.keys(columns)).filter(
            column => !isSet(columns[column]!)
        );
        return this.#draw
            .shuffle(orderable)
            .slice(0, this.#draw.upTo(2, 1))
            .map(column => ({
                column,
                direction: this.#draw.pick(['asc', 'desc'] as const),
                ...(isNullable(columns[column]!) && {
                    nulls: this.#draw.pick(['first', 'last'] as const),
                }),
            }));
    }

    #moves(): FetchMove[] {
        const { key, columns } = this.#document;
        const set = Object.entries(columns)
            .filter(([column]) => !key.includes(column))
            .slice(0, 2)
            .map(([column, type]) => [column, randomValue(this.#draw, type)] as const);
        return [
            {
                fetch: this.#draw.upTo(3, 1),
                key: keyOf(key, this.#draw.pick(this.#rows)),
                set: Object.fromEntries(set),
            },
        ];
    }

    #paging(): PagingCall {
        const isPage = this.#draw.chance(60);
        const views = this.#views();
        // An order or a move is only defined over rows whose values are of their types
        const isSound = this.#wrong === 0;
        const isOrdered = isPage && isSound && this.#draw.chance(50);
        return {
            call: isPage ? 'page' : 'countVisible',
            resource: this.#resource,
            views: views.views,
            fetch: this.#draw.pick(['rows', 'rows', 'rows', 'keys', 'keys', 'repeat', 'overfull']),
            moves: isSound && this.#draw.chance(20) ? this.#moves() : [],
            batchSize: this.#draw.upTo(3, 1),
            maxFetches: this.#draw.upTo(4, 1),
            ...(isPage && { ...views, limit: this.#draw.upTo(3, 1) }),
            ...(isOrdered && { order: this.#order(views.views) }),
            ...(!isOrdered && this.#draw.chance(20) && { after: this.#key() }),
        };
    }

    #update(
        writes: NonNullable<ResourceDocument['writes']>
    ): { readonly op: string; readonly patch: Row } | undefined {
        const names = Object.keys(writes.ops);
        if (names.length === 0) {
            return undefined;
        }
        const op = this.#draw.pick(names);
        const groups = writes.ops[op]!.groups.map(name => writes.groups[name]!);
        const changes = this.#draw
            .shuffle(groups.flatMap(group => group.columns.map(column => ({ column, group }))))
            .slice(0, this.#draw.upTo(3, 1))
            .map(({ column, group }) => [
                column,
                'transitions' in group && this.#draw.chance(70)
                    ? this.#draw.pick(group.transitions).to
                    : randomValue(this.#draw, this.#document.columns[column]!, this.#wrong),
            ]);
        return { op, patch: Object.fromEntries(changes) as Row };
    }

    #write(writes: NonNullable<ResourceDocument['writes']>): GeneratedCall {
        const draw = this.#draw;
        const resource = this.#resource;
        const row = () => randomRow(draw, this.#document, this.#wrong);
        const views = () => (draw.chance(70) ? { views: [] } : this.#views());
        const mode = () => draw.pick(['all-or-nothing', 'permitted-only']);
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
            () => many({ op: 'create', rows: draw.list(3, row, 1), ...views() }),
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
        return draw.pick(draws)();
    }
}

/**
 * Draws a case on a policy.
 *
 * @param draw - the random source
 * @param policy - what the calls are made on
 * @param policy.document - a document `definePolicy` accepts
 * @returns the world, principal and calls
 */
export const randomCase = (
    draw: Draw,
    { document }: Pick<GeneratedPolicy, 'document'>
): GeneratedCase => {
    const wrong = draw.chance(15) ? 3 : 0;
    const resources = Object.entries(document.resources).map(([resource, each]) => {
        const world = randomResourceWorld(draw, each, wrong);
        return {
            resource,
            world: { facts: world.facts, ...(draw.chance(93) && { rows: world.rows }) },
            calls: new CallDrawer(draw, { resource, wrong, document: each, rows: world.rows }),
        };
    });
    return {
        world: {
            facts: Object.fromEntries(
                draw
                    .some(document.facts, 94)
                    .map(({ name, type }) => [name, randomValue(draw, type, wrong)])
            ),
            resources: Object.fromEntries(
                resources.map(({ resource, world }) => [resource, world])
            ),
        },
        principal: randomPrincipal(draw, document),
        now: draw.pick([0, 1, 1000, 2000]),
        // A mistake may leave a valid policy with no resources
        calls:
            resources.length === 0
                ? []
                : draw.list(10, () => draw.pick(resources).calls.draw(), 4).flat(),
    };
};
