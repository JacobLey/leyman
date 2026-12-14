import type { Pool } from 'pg';
import type {
    DocumentInput,
    DocumentsPolicy,
    DocumentsWrite,
} from '@leyman/demo-lamassu-documents';
import type { Applier, AuditEntry, Authorized, Gate, GateOptions } from 'lamassu';
import { setTimeout } from 'node:timers/promises';
import { documentsPolicy, writePgDocuments } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { createGate, LamassuUsageError } from 'lamassu';
import { suite } from 'mocha-chain';
import { withDatabase } from '#test/helpers/database.js';
import { documentRows, NOW, users } from '#test/helpers/seed.js';

type Principal = GateOptions<DocumentsPolicy>['principal'];

const ada: Principal = { kind: 'user', id: users.ada };
const bob: Principal = { kind: 'user', id: users.bob };

/**
 * A gate for one write, on the sources given.
 *
 * @param principal - who writes
 * @param sources - a write transaction's, or the pool's
 * @param audit - the sink, if the test reads it
 * @returns a gate at `NOW`
 */
const gateFor = (
    principal: Principal,
    sources: DocumentsWrite['sources'],
    audit: (entry: AuditEntry<number>) => void = () => {}
): Gate<DocumentsPolicy> => createGate(documentsPolicy, { now: NOW, principal, audit, sources });

/**
 * Applies what the gate approved, or returns why it didn't.
 *
 * @param gate - the gate that decided
 * @param decided - what it decided
 * @param applier - a write transaction's
 * @returns what `apply` did, or the decision
 */
const applyIfApproved = async <After>(
    gate: Gate<DocumentsPolicy>,
    decided: Authorized<After, DocumentInput>,
    applier: Applier<DocumentInput>
) => (decided.outcome === 'approved' ? gate.apply(decided.approval, applier) : decided);

/**
 * Resolves once a session on this test's database waits on a lock. Each test has a database of its own, so the session
 * is the test's.
 *
 * @param pool - the test's pool
 */
const someoneWaits = async (pool: Pool): Promise<void> => {
    const { rows } = await pool.query<{ waiting: number }>(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
    );
    if (rows[0]!.waiting !== 0) {
        return;
    }

    await setTimeout(5);
    await someoneWaits(pool);
};

/**
 * Reads a document's title and archive time as the database holds them, or null once it's gone.
 *
 * @param pool - the test's pool
 * @param id - the document
 * @returns the title and archive time
 */
const stored = async (
    pool: Pool,
    id: number
): Promise<{ readonly title: string; readonly archivedAt: number | null } | null> => {
    const { rows } = await pool.query<{ title: string; archivedAt: string | null }>(
        'SELECT title, archived_at AS "archivedAt" FROM documents WHERE id = $1',
        [id]
    );
    return (
        rows.map(({ title, archivedAt }) => ({
            title,
            archivedAt: archivedAt === null ? null : Number(archivedAt),
        }))[0] ?? null
    );
};

const isAdmin = async (pool: Pool, user: number): Promise<boolean> => {
    const { rows } = await pool.query('SELECT 1 FROM org_admins WHERE user_id = $1', [user]);
    return rows.length > 0;
};

/**
 * Document 2's envelope, as a write returns it, with the title given.
 *
 * @param title - its new title
 * @returns its envelope's columns, and no optional views
 */
const envelopeOf = (title: string) => {
    const { id, workspaceId, orgId, recipientOrgId, folderId, createdBy, createdAt } =
        documentRows[1]!;
    return {
        id,
        workspaceId,
        orgId,
        recipientOrgId,
        folderId,
        createdBy,
        createdAt,
        title,
        views: {},
    };
};

const rename = (title: string) =>
    ({ op: 'rename', key: { id: 2 }, patch: { title }, views: ['envelope'] }) as const;
const archive = { op: 'archive', key: { id: 1 }, patch: { archivedAt: NOW }, views: [] } as const;

suite('Writes on the pg driver', () => {
    const withData = withDatabase();

    suite('The applier', () => {
        withData.test('Renames a document, returning it as written', async ({ pool }) => {
            const applied = await writePgDocuments(pool, async write => {
                const gate = gateFor(ada, write.sources);
                const decided = await gate.authorize('document', rename('Team plan, v2'));
                expect(decided.outcome).to.equal('approved');
                return applyIfApproved(gate, decided, write.applier);
            });
            expect(applied).to.deep.equal({
                outcome: 'ok',
                after: envelopeOf('Team plan, v2'),
            });
            expect(await stored(pool, 2)).to.deep.equal({
                title: 'Team plan, v2',
                archivedAt: null,
            });
        });

        withData.test(
            'Creates a document, and reports a taken key as a conflict',
            async ({ pool }) => {
                const create = (id: number) =>
                    ({
                        op: 'create',
                        row: {
                            id,
                            workspaceId: 2,
                            orgId: 2,
                            recipientOrgId: null,
                            folderId: 22,
                            createdBy: users.ada,
                            // A timestamp may be handed in as a Date, which the applier stores as milliseconds
                            // eslint-disable-next-line unicorn/prefer-temporal -- the gate takes a Date, as drivers return one
                            createdAt: new Date(NOW),
                            archivedAt: null,
                            title: 'Minutes',
                        },
                        views: [],
                    }) as const;
                const created = async (id: number) =>
                    writePgDocuments(pool, async write => {
                        const gate = gateFor(ada, write.sources);
                        const decided = await gate.authorize('document', create(id));
                        return applyIfApproved(gate, decided, write.applier);
                    });
                expect(await created(100)).to.deep.equal({ outcome: 'ok', after: null });
                expect(await stored(pool, 100)).to.deep.equal({
                    title: 'Minutes',
                    archivedAt: null,
                });
                // A create doesn't check that its key is free: the insert finds it taken
                expect(await created(2)).to.deep.equal({ outcome: 'conflict' });
            }
        );

        withData.test('Files, archives and deletes', async ({ pool }) => {
            const written = async (
                principal: Principal,
                request: Parameters<Gate<DocumentsPolicy>['authorize']>[1]
            ) =>
                writePgDocuments(pool, async write => {
                    const gate = gateFor(principal, write.sources);
                    const decided = await gate.authorize('document', request);
                    return applyIfApproved(gate, decided, write.applier);
                });
            expect(
                await written(ada, {
                    op: 'file',
                    key: { id: 2 },
                    patch: { folderId: 22 },
                    views: [],
                })
            ).to.deep.equal({ outcome: 'ok', after: null });
            // Ada sees no folder of workspace 4
            const misfiled = await written(ada, {
                op: 'file',
                key: { id: 2 },
                patch: { folderId: 41 },
                views: [],
            });
            expect(misfiled).to.have.property('outcome', 'forbidden');
            expect(misfiled).to.have.nested.property('verdicts[0].check', 'reference:folderId');
            // Archived, the document is no longer bob's to see, which the op allows
            expect(await written(bob, archive)).to.deep.equal({ outcome: 'ok', after: null });
            expect(await stored(pool, 1)).to.deep.equal({ title: 'Org charter', archivedAt: NOW });
            // Its share goes with it
            expect(await written(bob, { op: 'delete', key: { id: 3 } })).to.deep.equal({
                outcome: 'ok',
                after: null,
            });
            expect(await stored(pool, 3)).to.equal(null);
        });

        withData.test('Rolls the whole write back when a later step throws', async ({ pool }) => {
            await expect(
                writePgDocuments(pool, async write => {
                    const gate = gateFor(ada, write.sources);
                    const decided = await gate.authorize('document', rename('Lost'));
                    if (decided.outcome === 'approved') {
                        await gate.apply(decided.approval, write.applier);
                    }
                    throw new Error('A later step failed');
                })
            ).to.be.rejectedWith(Error, 'A later step failed');
            expect(await stored(pool, 2)).to.deep.equal({ title: 'Team plan', archivedAt: null });
        });
    });

    suite('The tripwire', () => {
        withData.test(
            'Refuses a write to documents outside an approved write',
            async ({ pool }) => {
                await expect(
                    pool.query("UPDATE documents SET title = 'Raw' WHERE id = 2")
                ).to.be.rejectedWith(Error, 'write to documents outside an approved write');
                // A write through the gate sets the plan only for its own transaction
                await writePgDocuments(pool, async write => {
                    const gate = gateFor(ada, write.sources);
                    const decided = await gate.authorize('document', rename('Via the gate'));
                    return applyIfApproved(gate, decided, write.applier);
                });
                await expect(
                    pool.query("UPDATE documents SET title = 'Raw' WHERE id = 2")
                ).to.be.rejectedWith(Error, 'outside an approved write');
                expect(await stored(pool, 2)).to.deep.equal({
                    title: 'Via the gate',
                    archivedAt: null,
                });
            }
        );

        withData.test(
            'Lets an unsafe raw write through, audited with its reason',
            async ({ pool }) => {
                const entries: AuditEntry<number>[] = [];
                const changed = await writePgDocuments(pool, async write =>
                    write.unsafeRawWrite(
                        gateFor(bob, write.sources, entry => {
                            entries.push(entry);
                        }),
                        { reason: 'trim titles' },
                        'UPDATE documents SET title = trim(title) WHERE workspace_id = $1',
                        [6]
                    )
                );
                expect(changed).to.equal(8);
                expect(entries).to.deep.equal([
                    {
                        kind: 'raw-write',
                        now: NOW,
                        principal: bob,
                        resource: 'document',
                        reason: 'trim titles',
                    },
                ]);
            }
        );

        withData.test('Refuses an unsafe raw write without a reason', async ({ pool }) => {
            await expect(
                writePgDocuments(pool, async write =>
                    write.unsafeRawWrite(
                        gateFor(bob, write.sources),
                        { reason: '' },
                        'UPDATE documents SET title = title',
                        []
                    )
                )
            ).to.be.rejectedWith(LamassuUsageError);
        });
    });

    suite('Races', () => {
        withData.test(
            'A revoke waits for a write that locked the row allowing it, and lands after',
            async ({ pool }) => {
                let revoked: Promise<unknown> = Promise.resolve();
                const applied = await writePgDocuments(pool, async write => {
                    const gate = gateFor(bob, write.sources);
                    const decided = await gate.authorize('document', archive);
                    // Bob may archive as an admin of org 1: his admin row is now locked
                    revoked = pool.query('DELETE FROM org_admins WHERE user_id = $1', [users.bob]);
                    await someoneWaits(pool);
                    return applyIfApproved(gate, decided, write.applier);
                });
                await revoked;
                expect(applied).to.deep.equal({ outcome: 'ok', after: null });
                expect(await stored(pool, 1)).to.have.property('archivedAt', NOW);
                expect(await isAdmin(pool, users.bob)).to.equal(false);
            }
        );

        withData.test(
            'A write that loads while a revoke is uncommitted waits, then decides without the row',
            async ({ pool }) => {
                const revoker = await pool.connect();
                try {
                    await revoker.query('BEGIN');
                    await revoker.query('DELETE FROM org_admins WHERE user_id = $1', [users.bob]);
                    const decided = writePgDocuments(pool, async write =>
                        gateFor(bob, write.sources).authorize('document', archive)
                    );
                    await someoneWaits(pool);
                    await revoker.query('COMMIT');
                    // Without the admin row, bob doesn't see document 1
                    expect(await decided).to.deep.equal({ outcome: 'not-found' });
                } finally {
                    revoker.release();
                }
                expect(await stored(pool, 1)).to.have.property('archivedAt', null);
            }
        );

        withData.test(
            'Without the locks, a write decided before a revoke lands after it',
            async ({ modules, pool }) => {
                // The pool's sources, outside the write's transaction: nothing is locked
                const gate = gateFor(bob, modules.pg.sources);
                const decided = await gate.authorize('document', archive);
                await pool.query('DELETE FROM org_admins WHERE user_id = $1', [users.bob]);
                const applied = await writePgDocuments(pool, async write =>
                    applyIfApproved(gate, decided, write.applier)
                );
                // The revoke committed first, and bob's write still landed
                expect(applied).to.deep.equal({ outcome: 'ok', after: null });
                expect(await isAdmin(pool, users.bob)).to.equal(false);
            }
        );

        withData.test(
            'A legal hold placed by locking the document stops a write waiting on it',
            async ({ pool }) => {
                const placer = await pool.connect();
                try {
                    await placer.query('BEGIN');
                    await placer.query('SELECT id FROM documents WHERE id = 1 FOR UPDATE');
                    await placer.query('INSERT INTO legal_holds VALUES (1)');
                    const decided = writePgDocuments(pool, async write =>
                        gateFor(bob, write.sources).authorize('document', archive)
                    );
                    await someoneWaits(pool);
                    await placer.query('COMMIT');
                    // Held, document 1 is seen by nobody
                    expect(await decided).to.deep.equal({ outcome: 'not-found' });
                } finally {
                    placer.release();
                }
            }
        );

        withData.test(
            'A second write of a row waits for the first, then decides on the row it left',
            async ({ pool }) => {
                let second: Promise<unknown> = Promise.resolve();
                await writePgDocuments(pool, async write => {
                    const gate = gateFor(ada, write.sources);
                    const decided = await gate.authorize('document', rename('First'));
                    second = writePgDocuments(pool, async other => {
                        const otherGate = gateFor(ada, other.sources);
                        const otherDecided = await otherGate.authorize(
                            'document',
                            rename('Second')
                        );
                        return applyIfApproved(otherGate, otherDecided, other.applier);
                    });
                    await someoneWaits(pool);
                    return applyIfApproved(gate, decided, write.applier);
                });
                expect(await second).to.deep.equal({
                    outcome: 'ok',
                    after: envelopeOf('Second'),
                });
            }
        );

        withData.test(
            'Without the locks, the second of two writes decided together is a conflict',
            async ({ modules, pool }) => {
                const first = gateFor(ada, modules.pg.sources);
                const second = gateFor(ada, modules.pg.sources);
                const decidedFirst = await first.authorize('document', rename('First'));
                const decidedSecond = await second.authorize('document', rename('Second'));
                expect(
                    await writePgDocuments(pool, async write =>
                        applyIfApproved(first, decidedFirst, write.applier)
                    )
                ).to.deep.equal({ outcome: 'ok', after: envelopeOf('First') });
                // The row changed under the second, so its conditional update found nothing
                expect(
                    await writePgDocuments(pool, async write =>
                        applyIfApproved(second, decidedSecond, write.applier)
                    )
                ).to.deep.equal({ outcome: 'conflict' });
            }
        );
    });
});
