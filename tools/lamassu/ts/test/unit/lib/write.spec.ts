import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Gate, UntypedPolicy } from '#internal/lib/policy.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type {
    Applier,
    ApplierInput,
    Approval,
    Authorized,
    AuthorizedMany,
    WriteVerdict,
} from '#internal/lib/write.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuApplyError, LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { writesDocument, writesWorld } from '#test/helpers/writes-domain.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * The gate, taking requests of any shape: these tests send malformed ones on purpose, which it must refuse at run time.
 */
type LooseGate = Omit<Gate<UntypedPolicy>, 'authorize' | 'authorizeMany'> & {
    readonly authorize: (resource: string, request: object) => Promise<Authorized>;
    readonly authorizeMany: (resource: string, request: object) => Promise<AuthorizedMany>;
};

const policy = definePolicy(writesDocument);
const ada: Principal<string, `${string}.${string}`> = { kind: 'user', id: 'ada' };
const d1 = writesWorld.resources.document.rows[0]!;

const gateOf = (
    principal: Principal<string, `${string}.${string}`>,
    world: MemoryWorld = writesWorld
): {
    readonly gate: LooseGate;
    readonly log: readonly unknown[];
    readonly audit: readonly AuditEntry[];
} => {
    const { sources, log } = memorySources(policy, world);
    const audit: AuditEntry[] = [];
    return {
        gate: createGate(policy, {
            principal,
            sources,
            now: 1000,
            audit: entry => {
                audit.push(entry);
            },
        }) as unknown as LooseGate,
        log,
        audit,
    };
};

const newDocument = {
    id: 'd9',
    folderId: 'f1',
    workspaceId: 'w1',
    orgId: 'acme',
    title: 'Draft',
    body: 'Words',
    createdBy: 'ada',
    createdAt: 1000,
    archivedAt: null,
    status: 'draft',
};

/**
 * An applier that writes nothing and returns what a database would: each new or updated row as written, each deleted
 * row as it was. Records what it was given.
 *
 * @param given - receives each call's input
 * @returns the applier
 */
const echo =
    (given: ApplierInput[] = []): Applier =>
    write => {
        given.push(write);
        return write.rows.map(row => {
            if ('row' in row) {
                return row.row;
            }
            return 'set' in row ? { ...row.before, ...row.set } : row.before;
        });
    };

const without = (row: Row, column: string): Row =>
    Object.fromEntries(Object.entries(row).filter(([name]) => name !== column));

const checksOf = (verdicts: readonly WriteVerdict[]): string[] =>
    verdicts.map(verdict => `${verdict.check} ${verdict.decidedBy.kind}`);

const approvalOf = async (
    call: Promise<{ readonly outcome: string; readonly approval?: Approval }>
): Promise<Approval> => {
    const decided = await call;
    expect(decided.outcome).to.equal('approved');
    return decided.approval!;
};

suite('authorize a create', () => {
    test('Approves a new row the rules allow, and applies exactly it', async () => {
        const { gate, log } = gateOf(ada);
        const decided = await gate.authorize('document', {
            op: 'create',
            row: newDocument,
            views: ['envelope'],
            optional: ['body'],
        });
        expect(decided).to.deep.equal({
            outcome: 'approved',
            approval: { resource: 'document', op: 'create', kind: 'create', keys: [{ id: 'd9' }] },
        });
        expect(Object.isFrozen(decided)).to.equal(true);
        // The body's legal hold is read for the optional view returned
        expect(log).to.deep.equal([
            { fact: 'memberWorkspaces' },
            { fact: 'suspended' },
            { resource: 'document', fact: 'legalHold', keys: [{ id: 'd9' }] },
            { resource: 'folder', keys: [{ id: 'f1' }] },
        ]);
        const given: ApplierInput[] = [];
        const applied = await gate.apply((decided as { approval: Approval }).approval, echo(given));
        expect(given).to.deep.equal([
            {
                kind: 'create',
                resource: 'document',
                op: 'create',
                rows: [{ key: { id: 'd9' }, row: newDocument }],
            },
        ]);
        expect(applied).to.deep.equal({
            outcome: 'ok',
            after: {
                id: 'd9',
                title: 'Draft',
                folderId: 'f1',
                workspaceId: 'w1',
                orgId: 'acme',
                createdBy: 'ada',
                createdAt: 1000,
                views: { body: { granted: true, value: { id: 'd9', body: 'Words' } } },
            },
        });
    });

    test('Returns no row without views, and checks no reference that is null', async () => {
        const { gate, log } = gateOf(ada);
        const approval = await approvalOf(
            gate.authorize('document', {
                op: 'create',
                row: { ...newDocument, folderId: null },
                views: [],
            })
        );
        expect(log).to.deep.equal([{ fact: 'memberWorkspaces' }, { fact: 'suspended' }]);
        expect(await gate.apply(approval, echo())).to.deep.equal({ outcome: 'ok', after: null });
    });

    test('Forbids a create its rules, references or after view deny, naming each check', async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorize('document', {
            op: 'create',
            row: { ...newDocument, workspaceId: 'w2', folderId: 'f2', createdBy: 'bob' },
            views: ['envelope'],
        });
        expect(decided.outcome).to.equal('forbidden');
        const { verdicts } = decided as { verdicts: readonly WriteVerdict[] };
        expect(checksOf(verdicts)).to.deep.equal([
            'create deny',
            'reference:folderId no-allow',
            'after:envelope no-allow',
            'view:envelope no-allow',
        ]);
        expect(verdicts[0]).to.deep.include({
            resource: 'document',
            key: { id: 'd9' },
            op: 'create',
            check: 'create',
            decision: 'deny',
            decidedBy: { kind: 'deny', rule: 'asSomeoneElse' },
            definite: true,
            tier: 0,
        });
        expect(verdicts[2]!.reasons).to.deep.equal(['not-a-member']);
    });

    test('Reports a new row that is missing a column, has another, or holds a bad value', async () => {
        const { gate, log } = gateOf(ada);
        const missing = without(newDocument, 'archivedAt');
        const cases: readonly (readonly [Row, string, string])[] = [
            [missing, 'archivedAt', 'is missing: a new row holds every column'],
            // The first column at fault in code-unit order, though the policy declares title first
            [
                without(without(newDocument, 'title'), 'body'),
                'body',
                'is missing: a new row holds every column',
            ],
            [{ ...newDocument, title: 5 }, 'title', 'must be string, got number 5'],
            [{ ...newDocument, color: 'red', amount: 1 }, 'amount', "isn't a column of document"],
        ];
        for (const [row, column, message] of cases) {
            expect(
                await gate.authorize('document', { row, op: 'create', views: [] })
            ).to.deep.equal({ column, message, outcome: 'invalid' });
        }
        expect(log).to.deep.equal([]);
        await expect(
            gate.authorize('document', { op: 'create', row: 'd9', views: [] })
        ).to.be.rejectedWith(LamassuUsageError, 'A new row must be an object');
    });
});

suite('authorize an update', () => {
    test('Approves an edit, giving the applier only the columns it changes', async () => {
        const { gate, log } = gateOf(ada);
        const approval = await approvalOf(
            gate.authorize('document', {
                op: 'edit',
                key: { id: 'd1' },
                patch: { title: 'Roadmap 2', body: 'Ship it' },
                views: ['envelope'],
            })
        );
        expect(approval).to.deep.equal({
            resource: 'document',
            op: 'edit',
            kind: 'update',
            keys: [{ id: 'd1' }],
        });
        expect(log).to.deep.equal([
            { resource: 'document', keys: [{ id: 'd1' }] },
            { fact: 'suspended' },
            { resource: 'document', fact: 'legalHold', keys: [{ id: 'd1' }] },
        ]);
        const given: ApplierInput[] = [];
        const applied = await gate.apply(approval, echo(given));
        expect(given).to.deep.equal([
            {
                kind: 'update',
                resource: 'document',
                op: 'edit',
                rows: [{ key: { id: 'd1' }, set: { title: 'Roadmap 2' }, before: d1 }],
            },
        ]);
        expect(applied).to.deep.include({ outcome: 'ok' });
        expect((applied as { after: Row }).after.title).to.equal('Roadmap 2');
    });

    test('Checks only the update rules when nothing changes', async () => {
        const { gate } = gateOf(ada);
        const approval = await approvalOf(
            gate.authorize('document', {
                op: 'publish',
                key: { id: 'd1' },
                patch: { status: 'draft' },
                views: [],
            })
        );
        const given: ApplierInput[] = [];
        await gate.apply(approval, echo(given));
        expect(given[0]!.rows).to.deep.equal([{ key: { id: 'd1' }, set: {}, before: d1 }]);
    });

    test('Forbids an update its rule set and a changed group deny, each named', async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorize('document', {
            op: 'edit',
            key: { id: 'd4' },
            patch: { body: 'New terms' },
            views: [],
        });
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['update deny', 'group:content deny']
        );
        expect(
            (decided as { verdicts: readonly WriteVerdict[] }).verdicts.map(
                verdict => verdict.reasons
            )
        ).to.deep.equal([['legal-hold'], ['archived']]);
    });

    test('Reports a key with no row, or a row the principal cannot target, as not found', async () => {
        const { gate } = gateOf(ada);
        for (const id of ['d2', 'd99']) {
            expect(
                await gate.authorize('document', {
                    op: 'edit',
                    key: { id },
                    patch: { title: 'x' },
                    views: [],
                })
            ).to.deep.equal({ outcome: 'not-found' });
        }
    });

    test('Follows the transition table, and forbids a change it has no entry for', async () => {
        const { gate } = gateOf(ada);
        await approvalOf(
            gate.authorize('document', {
                op: 'publish',
                key: { id: 'd1' },
                patch: { status: 'published' },
                views: [],
            })
        );
        const decided = await gate.authorize('document', {
            op: 'publish',
            key: { id: 'd1' },
            patch: { status: 'archived' },
            views: [],
        });
        expect(decided).to.deep.equal({
            outcome: 'forbidden',
            verdicts: [
                {
                    resource: 'document',
                    key: { id: 'd1' },
                    op: 'publish',
                    check: 'transition:status',
                    decision: 'deny',
                    decidedBy: { kind: 'no-transition' },
                    definite: true,
                    tier: 0,
                    rules: [],
                    reasons: [],
                },
            ],
        });
    });

    test('Checks leaving and entering on a move, and the reference of the column it changes', async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorize('document', {
            op: 'move',
            key: { id: 'd1' },
            patch: { folderId: 'f2' },
            views: [],
        });
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['reference:folderId no-allow']
        );
        await approvalOf(
            gate.authorize('document', {
                op: 'handOff',
                key: { id: 'd1' },
                patch: { folderId: null },
                views: [],
            })
        );
    });

    test('Reads the value after an update in the rules that see the change', async () => {
        const { gate } = gateOf(ada);
        await approvalOf(
            gate.authorize('share', {
                op: 'regrant',
                key: { documentId: 'd1', grantee: 'bob' },
                patch: { grants: ['body', 'envelope'] },
                views: ['entry'],
            })
        );
        const decided = await gate.authorize('share', {
            op: 'regrant',
            key: { documentId: 'd4', grantee: 'bob' },
            patch: { grants: ['envelope', 'body'], expiresAt: null },
            views: [],
        });
        const { verdicts } = decided as { verdicts: readonly WriteVerdict[] };
        expect(checksOf(verdicts)).to.deep.equal(['group:access deny']);
        expect(verdicts[0]!.reasons).to.deep.equal(['beyond-your-access']);
    });

    test("Reports a patch column the op doesn't write, or a bad value, before loading", async () => {
        const { gate, log } = gateOf(ada);
        const cases: readonly (readonly [Row, string, string])[] = [
            [
                { title: 'x', status: 'published' },
                'status',
                "isn't one document.edit writes (title, body, archivedAt)",
            ],
            [
                { workspaceId: 'w2' },
                'workspaceId',
                "isn't one document.edit writes (title, body, archivedAt)",
            ],
            [{ color: 'red' }, 'color', "isn't a column of document"],
            [{ title: null }, 'title', "is null, but string isn't nullable"],
        ];
        for (const [patch, column, message] of cases) {
            expect(
                await gate.authorize('document', {
                    patch,
                    op: 'edit',
                    key: { id: 'd1' },
                    views: [],
                })
            ).to.deep.equal({ column, message, outcome: 'invalid' });
        }
        expect(log).to.deep.equal([]);
    });

    test('Fails closed on a target row missing a column', async () => {
        const withoutStatus = without(d1, 'status');
        const { gate } = gateOf(ada, {
            ...writesWorld,
            resources: {
                ...writesWorld.resources,
                document: { ...writesWorld.resources.document, rows: [withoutStatus] },
            },
        });
        await expect(
            gate.authorize('document', { op: 'edit', key: { id: 'd1' }, patch: {}, views: [] })
        ).to.be.rejectedWith(LamassuLoaderError, 'status');
    });
});

suite('authorize a delete', () => {
    test('Approves a delete, applying it with the row as it was', async () => {
        const { gate } = gateOf(ada);
        const approval = await approvalOf(
            gate.authorize('document', { op: 'delete', key: { id: 'd1' } })
        );
        const given: ApplierInput[] = [];
        expect(await gate.apply(approval, echo(given))).to.deep.equal({
            outcome: 'ok',
            after: null,
        });
        expect(given).to.deep.equal([
            {
                kind: 'delete',
                resource: 'document',
                op: 'delete',
                rows: [{ key: { id: 'd1' }, before: d1 }],
            },
        ]);
    });

    test('Forbids a delete its rules deny', async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorize('document', { op: 'delete', key: { id: 'd4' } });
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['delete no-allow']
        );
    });
});

suite('authorize an upsert', () => {
    const share = {
        documentId: 'd1',
        grantee: 'cy',
        grants: ['envelope'],
        expiresAt: null,
        grantedBy: 'ada',
    };
    const upsertOf = (row: Row, patch?: Row): Row => ({
        row,
        op: 'upsert',
        onConflict: { op: 'regrant', patch: patch ?? { grants: ['envelope', 'body'] } },
        views: [],
    });

    test('Creates a row that does not exist, and updates one that does', async () => {
        const { gate } = gateOf(ada);
        expect(await approvalOf(gate.authorize('share', upsertOf(share)))).to.deep.equal({
            resource: 'share',
            op: 'create',
            kind: 'create',
            keys: [{ documentId: 'd1', grantee: 'cy' }],
        });
        const approval = await approvalOf(
            gate.authorize('share', upsertOf({ ...share, grantee: 'bob' }))
        );
        expect(approval).to.deep.include({ op: 'regrant', kind: 'update' });
        const given: ApplierInput[] = [];
        await gate.apply(approval, echo(given));
        expect(given[0]!.rows).to.deep.equal([
            {
                key: { documentId: 'd1', grantee: 'bob' },
                set: { grants: ['envelope', 'body'] },
                before: writesWorld.resources.share.rows[0],
            },
        ]);
    });

    test("Says nothing of a row under a parent the writer can't reference", async () => {
        const { gate, log } = gateOf(ada);
        const decided = await gate.authorize('share', upsertOf({ ...share, documentId: 'd2' }));
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['reference:documentId no-allow']
        );
        expect(log).to.not.deep.include({
            resource: 'share',
            keys: [{ documentId: 'd2', grantee: 'cy' }],
        });
    });

    test('Forbids an update of an existing row the writer cannot target, with its verdict', async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorize('share', upsertOf({ ...share, documentId: 'd3' }));
        const { verdicts } = decided as { verdicts: readonly WriteVerdict[] };
        expect(checksOf(verdicts)).to.deep.equal(['target no-allow']);
        expect(verdicts[0]!.op).to.equal('regrant');
    });

    test("Forbids an update of an existing row that its op's checks deny", async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorize(
            'share',
            upsertOf({ ...share, documentId: 'd4', grantee: 'bob' })
        );
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['group:access deny']
        );
    });

    test('Reports a bad row or patch as invalid, and a bad upsert as a usage error', async () => {
        const { gate } = gateOf(ada);
        expect(
            await gate.authorize('share', upsertOf({ ...share, grants: 'body' }))
        ).to.deep.include({
            outcome: 'invalid',
            column: 'grants',
        });
        expect(await gate.authorize('share', upsertOf(share, { grantedBy: 'cy' }))).to.deep.include(
            {
                outcome: 'invalid',
                column: 'grantedBy',
            }
        );
        const usage: readonly (readonly [string, Row, string])[] = [
            ['document', upsertOf(newDocument), 'document has no upsert (writes.upsert)'],
            [
                'share',
                { ...upsertOf(share), onConflict: 'regrant' },
                'An upsert needs onConflict: { op, patch }',
            ],
            [
                'share',
                { ...upsertOf(share), onConflict: { op: 'create', patch: {} } },
                'onConflict.op must be an update of share, not create',
            ],
            [
                'share',
                { ...upsertOf(share), onConflict: { op: 'regrant', patch: {}, views: [] } },
                'A onConflict request takes op, patch, not "views"',
            ],
            [
                'share',
                { ...upsertOf(share), key: {} },
                'A upsert request takes onConflict, op, optional, row, views, not "key"',
            ],
        ];
        for (const [resource, request, message] of usage) {
            await expect(gate.authorize(resource, request)).to.be.rejectedWith(
                LamassuUsageError,
                message
            );
        }
    });
});

suite('authorize, used wrongly', () => {
    test('Refuses a request that is not valid, naming what is wrong', async () => {
        const { gate } = gateOf(ada);
        const edit = { op: 'edit', key: { id: 'd1' }, patch: {}, views: [] };
        const usage: readonly (readonly [string, unknown, string])[] = [
            ['nope', edit, 'The policy has no resource "nope"'],
            ['folder', edit, 'folder declares no writes'],
            ['document', 'edit', 'authorize needs a request: { op, ... }'],
            ['document', null, 'authorize needs a request: { op, ... }'],
            [
                'document',
                { ...edit, op: 'rename' },
                'document has no write op "rename" (it has create, delete, edit, handOff, move, publish)',
            ],
            [
                'share',
                { ...edit, op: 7 },
                'share has no write op 7 (it has create, delete, regrant, upsert)',
            ],
            [
                'document',
                { ...edit, views: undefined },
                'A write needs views: the views of the written row to get back, [] for none',
            ],
            ['document', { ...edit, optional: 'body' }, 'optional must be an array of view names'],
            [
                'document',
                { ...edit, optional: ['body'] },
                'optional views need a required view: with none, no row is returned',
            ],
            [
                'document',
                { ...edit, views: ['envelope'], optional: ['envelope'] },
                'View "envelope" is asked for twice',
            ],
            ['document', { ...edit, views: ['entry'] }, 'document has no view "entry"'],
            ['document', { ...edit, views: [1] }, 'document has no view 1'],
            ['document', { ...edit, patch: [] }, 'patch must be an object: the columns to change'],
            ['document', { ...edit, key: 'd1' }, 'key needs a key object: { id }'],
            ['document', { ...edit, key: { id: 1 } }, 'key id must be string, got number 1'],
            [
                'document',
                { ...edit, row: newDocument },
                'A edit request takes key, op, optional, patch, views, not "row"',
            ],
            [
                'document',
                { op: 'delete', key: { id: 'd1' }, views: [] },
                'A delete request takes key, op, not "views"',
            ],
            [
                'document',
                { op: 'create', row: newDocument, views: [], key: {} },
                'A create request takes op, optional, row, views, not "key"',
            ],
        ];
        for (const [resource, request, message] of usage) {
            await expect(gate.authorize(resource, request as Row)).to.be.rejectedWith(
                LamassuUsageError,
                message
            );
        }
    });
});

suite('authorizeMany', () => {
    const editMany = (ids: readonly string[], mode: string): Row => ({
        op: 'edit',
        keys: ids.map(id => ({ id })),
        patch: { title: 'Same' },
        views: ['envelope'],
        mode,
    });

    test('Approves every row or none, all or nothing', async () => {
        const { gate } = gateOf(ada);
        expect(
            await gate.authorizeMany('document', editMany(['d1', 'd2'], 'all-or-nothing'))
        ).to.deep.equal({
            outcome: 'not-found',
        });
        const forbidden = await gate.authorizeMany(
            'document',
            editMany(['d1', 'd4'], 'all-or-nothing')
        );
        expect(
            checksOf((forbidden as { verdicts: readonly WriteVerdict[] }).verdicts)
        ).to.deep.equal(['update deny', 'group:content deny']);
        const decided = await gate.authorizeMany('document', editMany(['d1'], 'all-or-nothing'));
        expect(decided).to.deep.include({ outcome: 'approved', deniedCount: 0 });
        const applied = await gate.apply((decided as { approval: Approval }).approval, echo());
        expect((applied as { after: readonly Row[] }).after.map(row => row.title)).to.deep.equal([
            'Same',
        ]);
    });

    test('Approves the permitted rows only, counting the rest', async () => {
        const { gate } = gateOf(ada);
        const decided = await gate.authorizeMany(
            'document',
            editMany(['d4', 'd1', 'd99', 'd2'], 'permitted-only')
        );
        expect(decided).to.deep.include({ outcome: 'approved', deniedCount: 3 });
        expect((decided as { approval: Approval }).approval.keys).to.deep.equal([{ id: 'd1' }]);
    });

    test('Creates and deletes many', async () => {
        const { gate } = gateOf(ada);
        const created = await gate.authorizeMany('document', {
            op: 'create',
            rows: [newDocument, { ...newDocument, id: 'd8', workspaceId: 'w2' }],
            views: [],
            mode: 'permitted-only',
        });
        expect(created).to.deep.include({ outcome: 'approved', deniedCount: 1 });
        expect((created as { approval: Approval }).approval.keys).to.deep.equal([{ id: 'd9' }]);
        const deleted = await gate.authorizeMany('document', {
            op: 'delete',
            keys: [{ id: 'd1' }],
            mode: 'all-or-nothing',
        });
        expect(
            await gate.apply((deleted as { approval: Approval }).approval, echo())
        ).to.deep.equal({
            outcome: 'ok',
            after: [null],
        });
    });

    test('Reports the row at fault, or the patch', async () => {
        const { gate } = gateOf(ada);
        expect(
            await gate.authorizeMany('document', {
                op: 'create',
                rows: [newDocument, { ...newDocument, id: 3 }],
                views: [],
                mode: 'permitted-only',
            })
        ).to.deep.equal({
            outcome: 'invalid',
            column: 'id',
            message: 'must be string, got number 3',
            index: 1,
        });
        expect(
            await gate.authorizeMany('document', {
                ...editMany(['d1'], 'permitted-only'),
                patch: { title: 1 },
            })
        ).to.deep.equal({
            outcome: 'invalid',
            column: 'title',
            message: 'must be string, got number 1',
            index: null,
        });
    });

    test('Finds a key written twice among many in one pass', async () => {
        // A step quadratic in the keys takes many seconds here, past the test's timeout; a linear one, milliseconds
        const keys = Array.from({ length: 100_000 }, (_, index) => ({ id: `k${index}` }));
        const { gate } = gateOf();
        await expect(
            gate.authorizeMany('document', {
                op: 'delete',
                keys: [...keys, { id: 'k0' }],
                mode: 'all-or-nothing',
            })
        ).to.be.rejectedWith(LamassuUsageError, 'The key {"id":"k0"} is written twice');
    });

    test('Refuses a request that is not valid', async () => {
        const { gate } = gateOf(ada);
        const usage: readonly (readonly [Row, string])[] = [
            [
                editMany(['d1'], 'all'),
                "authorizeMany needs mode: 'all-or-nothing' or 'permitted-only'",
            ],
            [editMany(['d1', 'd1'], 'all-or-nothing'), 'The key {"id":"d1"} is written twice'],
            [
                { ...editMany([], 'all-or-nothing'), keys: { id: 'd1' } },
                'keys must be an array of keys',
            ],
            [
                { op: 'create', rows: newDocument, views: [], mode: 'permitted-only' },
                'rows must be an array of new rows',
            ],
            [
                { op: 'delete', keys: [], patch: {}, mode: 'permitted-only' },
                'A delete request takes keys, mode, op, not "patch"',
            ],
            [
                { op: 'create', rows: [], views: [], keys: [], mode: 'permitted-only' },
                'A create request takes mode, op, optional, rows, views, not "keys"',
            ],
            [
                { op: 'delete', keys: ['d1'], mode: 'permitted-only' },
                'key needs a key object: { id }',
            ],
        ];
        for (const [request, message] of usage) {
            await expect(gate.authorizeMany('document', request)).to.be.rejectedWith(
                LamassuUsageError,
                message
            );
        }
        await expect(gate.authorizeMany('document', [] as never)).to.be.rejectedWith(
            LamassuUsageError,
            'authorizeMany needs a request: { op, ... }'
        );
    });
});

suite('apply', () => {
    const editD1 = { op: 'edit', key: { id: 'd1' }, patch: { title: 'Next' }, views: [] };

    test('Spends the gate: every call after it is refused', async () => {
        const { gate } = gateOf(ada);
        const first = await approvalOf(gate.authorize('document', editD1));
        const second = await approvalOf(gate.authorize('document', editD1));
        await gate.apply(first, echo());
        const spent =
            'This gate is spent: it applied a write, so anything after it needs a new gate';
        await expect(gate.apply(second, echo())).to.be.rejectedWith(LamassuUsageError, spent);
        await expect(gate.authorize('document', editD1)).to.be.rejectedWith(
            LamassuUsageError,
            spent
        );
        await expect(
            gate.read('document', { id: 'd1' }, { views: ['envelope'] })
        ).to.be.rejectedWith(LamassuUsageError, spent);
    });

    test("Refuses an approval this gate didn't make, and an applier that isn't a function", async () => {
        const { gate } = gateOf(ada);
        const approval = await approvalOf(gate.authorize('document', editD1));
        const other = gateOf(ada).gate;
        const message = "apply needs an approval this gate's authorize or authorizeMany returned";
        await expect(other.apply(approval, echo())).to.be.rejectedWith(LamassuUsageError, message);
        await expect(gate.apply({ ...approval }, echo())).to.be.rejectedWith(
            LamassuUsageError,
            message
        );
        await expect(gate.apply(null as never, echo())).to.be.rejectedWith(
            LamassuUsageError,
            message
        );
        await expect(gate.apply(approval, 'write' as never)).to.be.rejectedWith(
            LamassuUsageError,
            'apply needs an applier'
        );
        // Neither spent the gate
        const applied = await gate.apply(approval, echo());
        expect(applied.outcome).to.equal('ok');
    });

    test('Reports a conflict when the applier found a row changed or gone', async () => {
        const { gate } = gateOf(ada);
        const approval = await approvalOf(gate.authorize('document', editD1));
        expect(await gate.apply(approval, async () => [null])).to.deep.equal({
            outcome: 'conflict',
        });
    });

    test("Throws when the applier's rows aren't exactly the ones approved", async () => {
        const cases: readonly (readonly [Applier, string])[] = [
            [
                () => 'done',
                'Applier for document: must return an array of 1 rows (or nulls), one per row it was given, in order',
            ],
            [() => [], 'must return an array of 1 rows'],
            [
                () => ['d1'],
                'row 0 ({"id":"d1"}) must be the row as written, or null when it found the row changed or gone',
            ],
            [
                () => [{ ...d1 }],
                'row 0 ({"id":"d1"}): title isn\'t what the approval holds, so the write isn\'t the one approved',
            ],
            [
                () => [{ ...d1, title: 'Next', body: 7 }],
                'row 0 ({"id":"d1"}): body must be string, got number 7',
            ],
        ];
        for (const [applier, message] of cases) {
            const { gate } = gateOf(ada);
            const approval = await approvalOf(gate.authorize('document', editD1));
            await expect(gate.apply(approval, applier)).to.be.rejectedWith(
                LamassuApplyError,
                message
            );
        }
        // A delete returns the row as it was
        const { gate } = gateOf(ada);
        const approval = await approvalOf(
            gate.authorize('document', { op: 'delete', key: { id: 'd1' } })
        );
        await expect(gate.apply(approval, () => [{ ...d1, title: 'Next' }])).to.be.rejectedWith(
            LamassuApplyError,
            "title isn't what the approval holds"
        );
        // A set is what it holds, every element: one in common isn't enough
        const regrant = gateOf(ada).gate;
        const grants = await approvalOf(
            regrant.authorize('share', {
                op: 'regrant',
                key: { documentId: 'd1', grantee: 'bob' },
                patch: { grants: ['body', 'envelope'] },
                views: [],
            })
        );
        await expect(
            regrant.apply(grants, input =>
                (input as Extract<ApplierInput, { kind: 'update' }>).rows.map(({ before }) => ({
                    ...before,
                    grants: ['envelope', 'other'],
                }))
            )
        ).to.be.rejectedWith(LamassuApplyError, "grants isn't what the approval holds");
    });
});

suite('unsafeRawWrite', () => {
    test('Audits the write, spends the gate, then runs it', async () => {
        const { gate, audit } = gateOf(ada);
        const order: string[] = [];
        expect(
            await gate.unsafeRawWrite('document', { reason: 'backfill statuses' }, () => {
                order.push(`run after ${audit.length} entries`);
                return 3;
            })
        ).to.equal(3);
        expect(order).to.deep.equal(['run after 1 entries']);
        expect(audit).to.deep.equal([
            {
                kind: 'raw-write',
                resource: 'document',
                reason: 'backfill statuses',
                principal: ada,
                now: 1000,
            },
        ]);
        await expect(
            gate.unsafeRawWrite('document', { reason: 'again' }, () => 1)
        ).to.be.rejectedWith(LamassuUsageError, 'spent');
    });

    test("Fails when the audit sink rejected the gate's unbounded service", async () => {
        const { sources } = memorySources(policy, writesWorld);
        const gate = createGate(policy, {
            sources,
            principal: {
                kind: 'unbounded-service',
                name: 'importer',
                reason: 'imports documents',
                scope: [],
            },
            now: 1000,
            audit: async () => {
                throw new Error('sink down');
            },
        });
        let isRun = false;
        await expect(
            gate.unsafeRawWrite('document', { reason: 'backfill' }, () => {
                isRun = true;
            })
        ).to.be.rejectedWith(Error, 'sink down');
        expect(isRun).to.equal(false);
    });

    test("Fails on the gate's rejected audit even when the sink accepts the raw write's", async () => {
        const { sources } = memorySources(policy, writesWorld);
        const entries: string[] = [];
        const gate = createGate(policy, {
            sources,
            principal: {
                kind: 'unbounded-service',
                name: 'importer',
                reason: 'imports documents',
                scope: [],
            },
            now: 1000,
            // Down for the gate's own entry only
            audit: async entry => {
                entries.push(entry.kind);
                if (entry.kind === 'unbounded-service') {
                    throw new Error('sink down');
                }
            },
        });
        let isRun = false;
        await expect(
            gate.unsafeRawWrite('document', { reason: 'backfill' }, () => {
                isRun = true;
            })
        ).to.be.rejectedWith(Error, 'sink down');
        expect(isRun).to.equal(false);
        expect(entries).to.deep.equal(['unbounded-service']);
    });

    test('Refuses a write or run that is not a function before spending or auditing', async () => {
        const { gate, audit } = gateOf();
        await expect(
            gate.unsafeRawWrite('document', { reason: 'backfill' }, 'UPDATE' as never)
        ).to.be.rejectedWith(LamassuUsageError, 'unsafeRawWrite needs a write');
        await expect(
            gate.unsafeUncheckedAggregate('document', { reason: 'total' }, 5 as never)
        ).to.be.rejectedWith(LamassuUsageError, 'unsafeUncheckedAggregate needs run');
        expect(audit).to.deep.equal([]);
        // Not spent: the next call works
        expect(await gate.unsafeRawWrite('document', { reason: 'backfill' }, () => 1)).to.equal(1);
    });

    test('Needs a reason and a resource of the policy', async () => {
        const { gate } = gateOf(ada);
        await expect(gate.unsafeRawWrite('document', { reason: ' ' }, () => 1)).to.be.rejectedWith(
            LamassuUsageError,
            'unsafeRawWrite needs a reason, which goes to the audit sink'
        );
        await expect(gate.unsafeRawWrite('nope', { reason: 'x' }, () => 1)).to.be.rejectedWith(
            LamassuUsageError,
            'The policy has no resource "nope"'
        );
    });
});

suite('writes by each principal', () => {
    const editD3 = { op: 'edit', key: { id: 'd3' }, patch: { title: 'x' }, views: [] };

    test("A service about a user plays the user's allow rules in a write, not its near rules", async () => {
        const service: Principal<string, `${string}.${string}`> = {
            kind: 'service',
            name: 'sync',
            about: 'ada',
            scope: ['document.edit', 'document.envelope', 'folder.envelope'],
        };
        const { gate } = gateOf(service);
        // Reading d3, the service plays near rules, which don't share
        const read = await gate.filter('document', [writesWorld.resources.document.rows[2]!], {
            views: ['envelope'],
        });
        expect(read.deniedCount).to.equal(1);
        // Writing it, ada's allow rules make it a target (shared), and her update rules deny it
        const decided = await gate.authorize('document', editD3);
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['update no-allow', 'group:content no-allow']
        );
        // An op outside the scope is denied, as a view outside it is
        const published = await gate.authorize('document', {
            op: 'publish',
            key: { id: 'd1' },
            patch: { status: 'published' },
            views: [],
        });
        expect(
            checksOf((published as { verdicts: readonly WriteVerdict[] }).verdicts)
        ).to.deep.equal(['update outside-scope', 'transition:status outside-scope']);
    });

    test('An unbounded service writes unless a deny rule holds, and only along the transition table', async () => {
        const service: Principal<string, `${string}.${string}`> = {
            kind: 'unbounded-service',
            name: 'importer',
            reason: 'imports documents',
            scope: ['document.edit', 'document.publish', 'document.envelope'],
        };
        const { gate, audit } = gateOf(service);
        await approvalOf(gate.authorize('document', editD3));
        const decided = await gate.authorize('document', {
            op: 'publish',
            key: { id: 'd4' },
            patch: { status: 'draft' },
            views: [],
        });
        expect(checksOf((decided as { verdicts: readonly WriteVerdict[] }).verdicts)).to.deep.equal(
            ['update deny', 'transition:status no-transition']
        );
        expect(audit.map(entry => entry.kind)).to.deep.equal(['unbounded-service']);
    });
});
