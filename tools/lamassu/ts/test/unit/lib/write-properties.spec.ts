import type { Context } from 'mocha';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Gate, UntypedPolicy } from '#internal/lib/policy.js';
import type { Principal } from '#internal/lib/principal.js';
import type { Applier, Approval, Authorized, AuthorizedMany } from '#internal/lib/write.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuApplyError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { asyncProperty } from '#test/helpers/async-property.js';
import { writesDocument, writesWorld } from '#test/helpers/writes-domain.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * The gate, taking requests of any shape: the properties build them at run time.
 */
type LooseGate = Omit<Gate<UntypedPolicy>, 'authorize' | 'authorizeMany'> & {
    readonly authorize: (resource: string, request: object) => Promise<Authorized>;
    readonly authorizeMany: (resource: string, request: object) => Promise<AuthorizedMany>;
};

const policy = definePolicy(writesDocument);
const ids = ['d1', 'd2', 'd3', 'd4'];
const users = ['ada', 'bob', 'cy'];
// Every id a scope may list: the views and the write ops
const scopeIds = [
    'folder.envelope',
    'attachment.content',
    'document.envelope',
    'document.body',
    'document.create',
    'document.delete',
    'document.edit',
    'document.publish',
    'document.move',
    'document.handOff',
    'share.entry',
    'share.create',
    'share.delete',
    'share.regrant',
];

// A scope: any ids, or all but a few, so that most scopes the property sees let something through
const scope = fc.oneof(
    fc.subarray(scopeIds),
    fc
        .subarray(scopeIds, { maxLength: 3 })
        .map(dropped => scopeIds.filter(id => !dropped.includes(id)))
);

const gateOf = (world: MemoryWorld, principal: Principal): LooseGate =>
    createGate(policy, {
        principal: principal as never,
        sources: memorySources(policy, world).sources,
        now: 1000,
        audit: () => {},
    }) as unknown as LooseGate;

const maybe = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | null> =>
    fc.option(arbitrary, { nil: null });

// The writes world with random viewer facts, holds and shares
const world: fc.Arbitrary<MemoryWorld> = fc
    .record({
        memberWorkspaces: fc.subarray(['w1', 'w2']),
        adminOrgs: fc.subarray(['acme', 'other']),
        suspended: fc.boolean(),
        holds: fc.tuple(...ids.map(() => fc.boolean())),
        shares: fc.tuple(
            ...ids.map(() =>
                maybe(
                    fc.record({
                        views: fc.subarray(['envelope', 'body']),
                        expiresAt: maybe(fc.constantFrom(500, 1500)),
                    })
                )
            )
        ),
    })
    .map(({ memberWorkspaces, adminOrgs, suspended, holds, shares }) => {
        const { document } = writesWorld.resources;
        return {
            ...writesWorld,
            facts: { memberWorkspaces, adminOrgs, suspended },
            resources: {
                ...writesWorld.resources,
                document: {
                    ...document,
                    facts: {
                        ...document.facts,
                        legalHold: [
                            ...ids.map((id, at) => ({ key: { id }, value: holds[at]! })),
                            ...document.facts.legalHold.slice(ids.length),
                        ],
                        share: [
                            ...ids.map((id, at) => ({ key: { id }, value: shares[at]! })),
                            ...document.facts.share.slice(ids.length),
                        ],
                    },
                },
            },
        };
    });

const key = fc.constantFrom(...ids).map(id => ({ id }));
const folder = fc.constantFrom('f1', 'f2', null);
const views = fc.subarray(['envelope', 'body'], { minLength: 1 });
const newDocument = fc
    .record({
        folderId: folder,
        workspaceId: fc.constantFrom('w1', 'w2'),
        createdBy: fc.constantFrom(...users),
        status: fc.constantFrom('draft', 'published'),
        title: fc.constantFrom('Notes', 'Plan'),
    })
    .map(changes => ({
        id: 'd9',
        orgId: 'acme',
        body: 'Draft',
        createdAt: 1000,
        archivedAt: null,
        ...changes,
    }));

// A request to `authorize` of each kind, on rows the world has (or a new one)
const request: fc.Arbitrary<readonly [string, Row]> = fc.oneof(
    fc
        .tuple(newDocument, views)
        .map(([row, asked]) => ['document', { row, op: 'create', views: asked }] as const),
    fc
        .tuple(key, fc.constantFrom('Plan', 'Roadmap'), views)
        .map(
            ([target, title, asked]) =>
                ['document', { op: 'edit', key: target, patch: { title }, views: asked }] as const
        ),
    fc
        .tuple(key, fc.constantFrom('draft', 'published', 'archived'))
        .map(
            ([target, status]) =>
                ['document', { op: 'publish', key: target, patch: { status }, views: [] }] as const
        ),
    fc
        .tuple(key, fc.constantFrom('move', 'handOff'), folder)
        .map(
            ([target, op, folderId]) =>
                ['document', { op, key: target, patch: { folderId }, views: [] }] as const
        ),
    key.map(target => ['document', { op: 'delete', key: target }] as const),
    fc
        .tuple(
            fc.constantFrom(...ids),
            fc.constantFrom(...users),
            fc.subarray(['envelope', 'body']),
            fc.subarray(['envelope', 'body'])
        )
        .map(
            ([documentId, grantee, grants, regrants]) =>
                [
                    'share',
                    {
                        op: 'upsert',
                        row: { documentId, grantee, grants, expiresAt: null, grantedBy: 'ada' },
                        onConflict: { op: 'regrant', patch: { grants: regrants } },
                        views: [],
                    },
                ] as const
        )
);

/**
 * What a write decided, without the approval's identity: the outcome, and for an approval its op and keys.
 *
 * @param decided - what `authorize` returned
 * @returns the decision, comparable across gates
 */
const decision = (decided: Authorized): unknown =>
    decided.outcome === 'approved'
        ? { outcome: 'approved', op: decided.approval.op, keys: decided.approval.keys }
        : { outcome: decided.outcome };

const opIdOf = (resource: string, decided: Authorized): string =>
    decided.outcome === 'approved' ? `${resource}.${decided.approval.op}` : '';

suite('Write properties', () => {
    test('A delegated principal writes nothing its user could not, and only ops in its scope', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        await fc.assert(
            asyncProperty(
                world,
                fc.constantFrom(...users),
                scope,
                request,
                async (facts, user, listed, [resource, given]) => {
                    const delegated = await gateOf(facts, {
                        user,
                        scope: listed,
                        kind: 'delegated',
                        agent: 'assistant',
                    }).authorize(resource, given);
                    fc.pre(delegated.outcome === 'approved');
                    const own = await gateOf(facts, { kind: 'user', id: user }).authorize(
                        resource,
                        given
                    );
                    expect(decision(own)).to.deep.equal(decision(delegated));
                    expect(listed).to.include(opIdOf(resource, delegated));
                }
            ),
            { numRuns: 100, seed: 20_261_401 }
        );
    });

    test('A service writing about a user writes nothing the user could not, and only ops in its scope', async () => {
        await fc.assert(
            asyncProperty(
                world,
                fc.constantFrom(...users),
                scope,
                request,
                async (facts, about, listed, [resource, given]) => {
                    const service = await gateOf(facts, {
                        about,
                        scope: listed,
                        kind: 'service',
                        name: 'importer',
                    }).authorize(resource, given);
                    fc.pre(service.outcome === 'approved');
                    const own = await gateOf(facts, { kind: 'user', id: about }).authorize(
                        resource,
                        given
                    );
                    expect(decision(own)).to.deep.equal(decision(service));
                    expect(listed).to.include(opIdOf(resource, service));
                }
            ),
            { numRuns: 100, seed: 20_261_402 }
        );
    });

    test('A scope that lists everything writes exactly what its user writes', async () => {
        await fc.assert(
            asyncProperty(
                world,
                fc.constantFrom(...users),
                request,
                async (facts, user, [resource, given]) => {
                    const delegated = await gateOf(facts, {
                        user,
                        kind: 'delegated',
                        agent: 'assistant',
                        scope: scopeIds,
                    }).authorize(resource, given);
                    const service = await gateOf(facts, {
                        kind: 'service',
                        name: 'importer',
                        about: user,
                        scope: scopeIds,
                    }).authorize(resource, given);
                    const own = await gateOf(facts, { kind: 'user', id: user }).authorize(
                        resource,
                        given
                    );
                    expect(decision(delegated)).to.deep.equal(decision(own));
                    expect(decision(service)).to.deep.equal(decision(own));
                }
            ),
            { numRuns: 200, seed: 20_261_403 }
        );
    });

    suite('An approval applies only to the input it checked', () => {
        // Requests ada's own rights approve in the writes world, and the row each writes
        const approvable = fc.oneof(
            fc
                .record({
                    title: fc.string({ maxLength: 3 }),
                    body: fc.string({ maxLength: 3 }),
                    archivedAt: maybe(fc.integer({ min: 0, max: 3000 })),
                })
                .map(patch => ({
                    request: { patch, op: 'edit', key: { id: 'd1' }, views: [] },
                    written: { ...writesWorld.resources.document.rows[0]!, ...patch },
                })),
            fc.string({ maxLength: 3 }).map(title => {
                const row = {
                    title,
                    id: 'd9',
                    folderId: 'f1',
                    workspaceId: 'w1',
                    orgId: 'acme',
                    body: 'Draft',
                    createdBy: 'ada',
                    createdAt: 1000,
                    archivedAt: null,
                    status: 'draft',
                };
                return { request: { row, op: 'create', views: [] }, written: row };
            }),
            fc.constant({
                request: { op: 'delete', key: { id: 'd1' } },
                written: writesWorld.resources.document.rows[0] as Row,
            })
        );
        // Another value of a column's type: a string grows, a timestamp moves, a null becomes one
        const otherValue = (value: unknown): unknown => {
            if (typeof value === 'string') {
                return `${value}~`;
            }
            return typeof value === 'number' ? value + 1 : 0;
        };
        const ada: Principal = { kind: 'user', id: 'ada' };

        test('Any column written otherwise fails the apply', async () => {
            await fc.assert(
                asyncProperty(
                    approvable,
                    fc.constantFrom(
                        'id',
                        'folderId',
                        'workspaceId',
                        'orgId',
                        'title',
                        'body',
                        'createdBy',
                        'createdAt',
                        'archivedAt',
                        'status'
                    ),
                    async ({ request: given, written }, column) => {
                        const gate = gateOf(writesWorld, ada);
                        const decided = await gate.authorize('document', given);
                        expect(decided.outcome).to.equal('approved');
                        const changedRow = { ...written, [column]: otherValue(written[column]) };
                        await expect(
                            gate.apply((decided as { approval: Approval }).approval, () => [
                                changedRow,
                            ])
                        ).to.be.rejectedWith(LamassuApplyError, column);
                    }
                ),
                { numRuns: 300, seed: 20_261_404 }
            );
        });

        test('The row exactly as approved applies, once, and only on the gate that approved it', async () => {
            await fc.assert(
                asyncProperty(approvable, async ({ request: given, written }) => {
                    const gate = gateOf(writesWorld, ada);
                    const other = gateOf(writesWorld, ada);
                    const decided = await gate.authorize('document', given);
                    const { approval } = decided as { approval: Approval };
                    const applier: Applier = () => [written];
                    await expect(other.apply(approval, applier)).to.be.rejectedWith(
                        LamassuUsageError,
                        'needs an approval'
                    );
                    expect(await gate.apply(approval, applier)).to.deep.equal({
                        outcome: 'ok',
                        after: null,
                    });
                    await expect(gate.apply(approval, applier)).to.be.rejectedWith(
                        LamassuUsageError,
                        'spent'
                    );
                }),
                { numRuns: 200, seed: 20_261_405 }
            );
        });
    });
});
