import type { Context } from 'mocha';
import type { World } from '@leyman/lamassu-random-policies';
import type { PolicyDescription } from '#internal/lib/describe.js';
import type { PolicyDocument, ResourceDocument, RuleSetDocument } from '#internal/lib/document.js';
import type { LoadLogEntry } from '#internal/lib/memory.js';
import type { CandidateRequest, PageOrder } from '#internal/lib/paging.js';
import type { Gate, GateOptions, UntypedPolicy } from '#internal/lib/policy.js';
import type { Authorized } from '#internal/lib/write.js';
import type { ReferenceSetting } from '#test/helpers/reference.js';
import { expect } from '@leyman/expect';
import { PolicyGenerator } from '@leyman/lamassu-random-policies';
import { Random } from '@leyman/seeded-random';
import { suite, test } from 'mocha-chain';
import { byCodeUnit } from '#internal/lib/document.js';
import { createGate, definePolicy, describePolicy, memorySources } from '#internal/lib/policy.js';
import { decode, encodeRow } from '#test/helpers/encoding.js';
import { rowsAfter } from '#test/helpers/order.js';
import { referenceVerdicts, rulesVerdict, subjectOf } from '#test/helpers/reference.js';
import { isInScope } from '#test/helpers/scope-memory.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * The gate, taking requests of any shape: the draws build them at run time.
 */
type LooseGate = Omit<Gate<UntypedPolicy>, 'authorize'> & {
    readonly authorize: (resource: string, request: object) => Promise<Authorized>;
};

/**
 * One drawn policy, world and principal, a gate over them, and what the reference model needs to decide the same.
 */
interface Case {
    readonly random: Random;
    readonly generator: PolicyGenerator;
    readonly document: PolicyDocument;
    readonly world: World;
    readonly gate: LooseGate;
    readonly log: readonly LoadLogEntry[];
    readonly setting: ReferenceSetting;
}

/**
 * The code rule of every resource that has one: a boolean that depends on everything it is given.
 *
 * @param row - the columns it declares
 * @param facts - the facts it declares
 * @param context - the rule context
 * @param context.now - the gate's `now`
 * @returns whether their JSON has an even length
 */
const isEven = (row: Row, facts: Row, { now }: { readonly now: number }): boolean =>
    // A set comes as its loader or caller wrote it, a value twice included
    JSON.stringify(decode([row, facts, now])).length % 2 === 0;

/**
 * Leaves out some sources of facts that no deny rule reads, as an app may.
 *
 * @param random - decides which
 * @param world - with every fact
 * @param required - the facts that must have a source
 * @returns the rest of the world
 */
const withoutSomeFacts = (
    random: Random,
    world: World,
    required: PolicyDescription['required']
): World => {
    const given = <T>(facts: Readonly<Record<string, T>>, needed: readonly string[] = []) =>
        Object.fromEntries(
            Object.entries(facts).filter(([name]) => needed.includes(name) || random.chance(80))
        );
    return {
        facts: given(world.facts, required.viewerFacts),
        resources: Object.fromEntries(
            Object.entries(world.resources).map(([name, { rows, facts }]) => {
                const needed = Object.hasOwn(required.rowFacts, name)
                    ? required.rowFacts[name]
                    : undefined;
                return [name, { rows, facts: given(facts, needed) }];
            })
        ),
    };
};

const drawCase = (seed: number): Case => {
    const random = new Random(seed);
    const generator = new PolicyGenerator(random);
    const document = generator.policy();
    const code = Object.fromEntries(
        Object.entries(document.resources)
            .filter(([, resource]) => resource.code.length > 0)
            .map(([name]) => [name, { rule: isEven }])
    );
    const policy = definePolicy(document, { code });
    const { required } = describePolicy(policy);
    const world = withoutSomeFacts(random, generator.world(document), required);
    const principal = generator.principal(document);
    const now = generator.value('timestamp') as number;
    // Writes need a loader for the row they change, and so do some deny rules
    const withoutLoad = random.some(
        Object.entries(document.resources)
            .filter(
                ([name, { writes }]) => writes === undefined && !required.loaders.includes(name)
            )
            .map(([name]) => name),
        50
    );
    const { sources, log } = memorySources(policy, world);
    const resources = Object.fromEntries(
        Object.entries(sources.resources as Readonly<Record<string, object>>).map(
            ([name, resource]) => [
                name,
                withoutLoad.includes(name) ? { ...resource, load: undefined } : resource,
            ]
        )
    );
    return {
        random,
        generator,
        document,
        world,
        log,
        gate: createGate(policy, {
            now,
            principal,
            sources: { ...sources, resources },
            audit: () => {},
            loadConcurrency: 1 + random.below(3),
        } as GateOptions<UntypedPolicy>) as unknown as LooseGate,
        setting: { policy: document, world, withoutLoad, principal, now, code },
    };
};

// Enough to reach every outcome the tests list, and the rare scopes: about one policy in 150 compares two boolean facts
// of which one can match no row, in a way that shows in what the scope selects
const policyCount = 800;

// Runs a check for each of a run of seeds, naming the one that fails: `drawCase` with it makes the same case again.
const forSeeds = async (check: (seed: number) => Promise<void>): Promise<void> => {
    for (let seed = 1; seed <= policyCount; seed++) {
        try {
            await check(seed);
        } catch (error) {
            throw new Error(`Policy ${seed} of ${policyCount} decides otherwise`, { cause: error });
        }
    }
};

// A key is loaded at most once by a gate, whatever it is asked.
const expectEachLoadedOnce = (log: readonly LoadLogEntry[]): void => {
    const loaded: string[] = [];
    for (const entry of log) {
        const loads =
            'keys' in entry ? entry.keys.map(key => ({ ...entry, keys: [key] })) : [entry];
        loaded.push(...loads.map(load => JSON.stringify(load)));
    }
    expect(loaded).to.deep.equal([...new Set(loaded)]);
};

const isSame = (a: unknown, b: unknown): boolean =>
    Array.isArray(a) && Array.isArray(b)
        ? a.every(item => b.includes(item)) && b.every(item => a.includes(item))
        : a === b;

// The checks that deny a write, by SPEC.md section 14.2, or `null` for a row the principal can't write to.
const deniedChecks = (
    setting: ReferenceSetting,
    write: {
        readonly resource: string;
        readonly op: string;
        readonly row: Row | null;
        readonly views: readonly string[];
    }
): readonly string[] | null => {
    const { resource: name, op, row } = write;
    const { principal } = setting;
    const resource = setting.policy.resources[name]!;
    const writes = resource.writes!;
    const isShown = (view: string, of: Row): boolean =>
        referenceVerdicts(setting, name, [of], [view])[0]!.decision === 'allow';
    if (row !== null && !isShown(writes.target, row)) {
        return null;
    }
    const isOpInScope = principal.kind === 'user' || principal.scope.includes(`${name}.${op}`);
    const denied: string[] = [];
    const check = (label: string, rules: RuleSetDocument | undefined, of: Row): void => {
        if (
            !isOpInScope ||
            rules === undefined ||
            rulesVerdict(setting, name, rules, of).decision === 'deny'
        ) {
            denied.push(label);
        }
    };
    const { after } = setting;
    if (after === null || after === undefined) {
        check('delete', writes.delete, row!);
        return denied;
    }
    const changed = new Set(
        Object.keys(resource.columns).filter(
            column => row === null || !isSame(row[column], after[column])
        )
    );
    if (row === null) {
        check('create', writes.create.rules, after);
    } else {
        check('update', writes.update, row);
        const { groups } = writes.ops[op]!;
        for (const groupName of groups) {
            const group = writes.groups[groupName]!;
            if (group.columns.every(column => !changed.has(column))) {
                continue;
            }
            if ('rules' in group) {
                check(`group:${groupName}`, group.rules, row);
            } else if ('transitions' in group) {
                const [column] = group.columns as [string];
                const taken = group.transitions.find(
                    ({ from, to }) => from === row[column] && to === after[column]
                );
                check(`transition:${groupName}`, taken?.rules, row);
            } else {
                check(`leave:${groupName}`, group.leave, row);
                check(`enter:${groupName}`, group.enter, after);
            }
        }
    }
    for (const [column, rules] of Object.entries(writes.references)) {
        if (changed.has(column) && after[column] !== null) {
            check(`reference:${column}`, rules, after);
        }
    }
    const kept = (row === null ? writes.create : writes.ops[op]!).after;
    if ('keepsVisible' in kept && !isShown(kept.keepsVisible, after)) {
        denied.push(`after:${kept.keepsVisible}`);
    }
    denied.push(...write.views.filter(view => !isShown(view, after)).map(view => `view:${view}`));
    return denied;
};

// Draws a page's order over the columns the views show, none twice.
const drawOrder = (
    random: Random,
    resource: ResourceDocument,
    views: readonly string[]
): readonly PageOrder[] => {
    const shown = new Set(views.flatMap(view => resource.views[view]!.columns));
    const sortable = [...shown].filter(column => !resource.columns[column]!.startsWith('set<'));
    return random
        .shuffle(sortable)
        .slice(0, random.below(3))
        .map(column => ({
            column,
            direction: random.pick(['asc', 'desc'] as const),
            ...(resource.columns[column]!.endsWith('?') && {
                nulls: random.pick(['first', 'last'] as const),
            }),
        }));
};

suite('Random policies', () => {
    test('Read as the reference model decides, by every call', async function (this: Context) {
        // Whole random policies, several calls each: a second or two, where the default of 2s leaves no margin
        this.timeout(20_000);
        const seen = new Set<string>();
        await forSeeds(async seed => {
            const { random, generator, document, world, gate, log, setting } = drawCase(seed);
            for (const [name, resource] of Object.entries(document.resources)) {
                const all = world.resources[name]!.rows;
                const rows = random.some(all, 70);
                const names = random.shuffle(Object.keys(resource.views));
                const views = names.slice(0, 1 + random.below(2));
                const optional = random.some(names.slice(views.length), 50);
                const isVisible = (view: string, row: Row): boolean =>
                    referenceVerdicts(setting, name, [row], [view])[0]!.decision === 'allow';
                const isReturned = (row: Row): boolean => views.every(view => isVisible(view, row));
                const columnsOf = (view: string, row: Row): Row =>
                    Object.fromEntries(
                        resource.views[view]!.columns.map(column => [column, row[column]])
                    );
                const returned = (row: Row): Row => ({
                    ...Object.fromEntries(
                        views.flatMap(view => Object.entries(columnsOf(view, row)))
                    ),
                    views: Object.fromEntries(
                        optional.map(view => [
                            view,
                            isVisible(view, row)
                                ? { granted: true, value: columnsOf(view, row) }
                                : { granted: false },
                        ])
                    ),
                });
                const keyOf = (row: Row): Row =>
                    Object.fromEntries(resource.key.map(column => [column, row[column]]));
                const given = rows.map(row => encodeRow(random, resource, row));
                const allowed = rows.filter(row => isReturned(row));
                const request = { views, optional } as never;

                const filtered = await gate.filter(name, given, request);
                expect(decode(filtered.visible)).to.deep.equal(
                    allowed.map(row => decode(returned(row)))
                );
                expect(filtered.deniedCount).to.equal(rows.length - allowed.length);
                seen.add(allowed.length > 0 ? 'a row returned' : 'no row returned');

                const verdicts = await gate.explain(name, given, request);
                const expected = referenceVerdicts(setting, name, rows, [...views, ...optional]);
                expect(verdicts.map(verdict => verdict.decision)).to.deep.equal(
                    expected.map(verdict => verdict.decision)
                );
                expect(
                    verdicts.filter(
                        (verdict, index) => verdict.definite && !expected[index]!.definite
                    )
                ).to.deep.equal([]);

                const hasLoad = !setting.withoutLoad.includes(name);
                if (hasLoad) {
                    // Whatever else the objects say, the rows are read again by key
                    const found = await gate.fromKeys(
                        name,
                        given.map(row => ({ ...row, name: 'forged' })),
                        { views, optional, mode: 'filter' } as never
                    );
                    expect(decode((found as { visible: unknown }).visible)).to.deep.equal(
                        allowed.map(row => decode(returned(row)))
                    );
                }

                // Copies whose columns that change may have changed since
                const copies = rows.map(row => ({
                    ...row,
                    ...Object.fromEntries(
                        Object.entries(resource.columns)
                            .filter(
                                ([column]) =>
                                    !resource.immutable.includes(column) &&
                                    !resource.key.includes(column) &&
                                    random.chance(50)
                            )
                            .map(([column, type]) => [column, generator.value(type)])
                    ),
                }));
                const decided = await gate.fromCopies(name, copies, request);
                const isIn = (list: readonly unknown[], row: Row): boolean =>
                    list.some(item =>
                        resource.key.every(column => (item as Row)[column] === row[column])
                    );
                for (const row of rows) {
                    if (isIn(decided.allowed, row)) {
                        expect(isReturned(row)).to.equal(true);
                        seen.add('a copy allowed');
                    } else if (isIn(decided.denied, row)) {
                        expect(isReturned(row)).to.equal(false);
                        seen.add('a copy denied');
                    } else {
                        expect(isIn(decided.recheck, row)).to.equal(true);
                        seen.add('a copy to recheck');
                    }
                }

                const scope = await gate.scope(name, { views } as never);
                const scopeWorld = {
                    world,
                    policy: document,
                    subject: subjectOf(setting.principal),
                };
                for (const row of all) {
                    const isFetched = isInScope(scopeWorld, scope, row);
                    if (isReturned(row)) {
                        expect(isFetched).to.equal(true);
                    } else if (scope.exact) {
                        expect(isFetched).to.equal(false);
                    }
                }
                seen.add(scope.exact ? 'an exact scope' : 'a widened scope');

                const order = drawOrder(random, resource, views);
                const isByKeys = hasLoad && random.chance(40);
                const paged: unknown[] = [];
                let after: unknown = null;
                do {
                    const page = await gate.page(name, {
                        views,
                        optional,
                        order,
                        after,
                        cursor: 'unsafePlain',
                        limit: 1 + random.below(4),
                        batchSize: 1 + random.below(5),
                        maxFetches: 1 + random.below(3),
                        fetch: ({ after: from, limit, scope: asked }: CandidateRequest) => {
                            const batch = rowsAfter(all, order, resource.key, from)
                                .filter(row => isInScope(scopeWorld, asked, row))
                                .slice(0, limit);
                            return isByKeys
                                ? {
                                      keys: batch.map(row => ({
                                          ...keyOf(row),
                                          ...Object.fromEntries(
                                              order.map(({ column }) => [column, row[column]])
                                          ),
                                      })),
                                  }
                                : batch.map(row => encodeRow(random, resource, row));
                        },
                    } as never);
                    paged.push(...page.visible);
                    after = page.nextCursor;
                } while (after !== null);
                expect(decode(paged)).to.deep.equal(
                    rowsAfter(all, order, resource.key, null)
                        .filter(row => isReturned(row))
                        .map(row => decode(returned(row)))
                );
            }
            expectEachLoadedOnce(log);
        });
        expect([...seen].toSorted(byCodeUnit)).to.deep.equal([
            'a copy allowed',
            'a copy denied',
            'a copy to recheck',
            'a row returned',
            'a widened scope',
            'an exact scope',
            'no row returned',
        ]);
    });

    test('Decide a write as the reference model does, check by check', async function (this: Context) {
        // As above
        this.timeout(20_000);
        const seen = new Set<string>();
        await forSeeds(async seed => {
            const { random, generator, document, world, gate, log, setting } = drawCase(seed);
            for (const [name, resource] of Object.entries(document.resources)) {
                const { writes } = resource;
                if (writes === undefined) {
                    continue;
                }
                const op = random.pick(['create', 'delete', ...Object.keys(writes.ops)]);
                const groups = Object.hasOwn(writes.ops, op) ? writes.ops[op]!.groups : [];
                const row = op === 'create' ? null : random.pick(world.resources[name]!.rows);
                const patch = Object.fromEntries(
                    random
                        .some(
                            groups.flatMap(group => writes.groups[group]!.columns),
                            60
                        )
                        .map(column => [column, generator.value(resource.columns[column]!)])
                );
                const fresh = generator.newRow(resource);
                const after = row === null ? fresh : { ...row, ...patch };
                const views = op === 'delete' ? [] : random.some(Object.keys(resource.views), 30);
                const key = Object.fromEntries(resource.key.map(column => [column, after[column]]));
                let request: object = { op, key };
                if (op === 'create') {
                    request = { op, views, row: encodeRow(random, resource, fresh) };
                } else if (op !== 'delete') {
                    request = { op, key, views, patch: encodeRow(random, resource, patch) };
                }
                const denied = deniedChecks(
                    { ...setting, after: op === 'delete' ? null : after },
                    { op, row, views, resource: name }
                );
                const decided = await gate.authorize(name, request);
                if (denied === null) {
                    expect(decided.outcome).to.equal('not-found');
                } else {
                    expect(
                        decided.outcome === 'forbidden'
                            ? decided.verdicts.map(verdict => verdict.check).toSorted(byCodeUnit)
                            : []
                    ).to.deep.equal(denied.toSorted(byCodeUnit));
                    expect(decided.outcome).to.equal(
                        denied.length === 0 ? 'approved' : 'forbidden'
                    );
                }
                seen.add(`${row === null || op === 'delete' ? op : 'update'}: ${decided.outcome}`);
            }
            expectEachLoadedOnce(log);
        });
        expect([...seen].toSorted(byCodeUnit)).to.deep.equal([
            'create: approved',
            'create: forbidden',
            'delete: approved',
            'delete: forbidden',
            'delete: not-found',
            'update: approved',
            'update: forbidden',
            'update: not-found',
        ]);
    });
});
