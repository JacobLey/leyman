import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import type {
    DocumentInput,
    DocumentsPolicy,
    DocumentsWrite,
    DrizzleStatement,
    PgStatement,
} from '@leyman/demo-lamassu-documents';
import type { Applier, AuditEntry, Authorized, Gate, GateOptions } from 'lamassu';
import { setTimeout } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
    documentsPolicy,
    writeDrizzleDocuments,
    writePgDocuments,
} from '@leyman/demo-lamassu-documents';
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
    sources: DocumentsWrite<readonly unknown[]>['sources'],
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

/**
 * A new document of ada's in workspace 2.
 *
 * @param id - its key
 * @returns the row, as a create request takes it
 */
const newDocument = (id: number) => ({
    id,
    workspaceId: 2,
    orgId: 2,
    recipientOrgId: null,
    folderId: 22,
    createdBy: users.ada,
    createdAt: NOW,
    archivedAt: null,
    title: `Minutes ${id}`,
});

/**
 * A query a client sent.
 */
interface Sent {
    readonly text: string;
    readonly values: readonly unknown[];
}

/**
 * Wraps a pool so every client it lends records what it sends, and how many of its queries were in flight at once.
 *
 * @param pool - the test's pool
 * @returns the wrapped pool, the queries sent, and the most in flight on one client at once
 */
const watch = (
    pool: Pool
): { readonly pool: Pool; readonly sent: readonly Sent[]; readonly mostAtOnce: () => number } => {
    const sent: Sent[] = [];
    let most = 0;
    const connect = async (): Promise<PoolClient> => {
        const client = await pool.connect();
        let inFlight = 0;
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        return new Proxy(client, {
            get: (target, name, receiver): unknown =>
                name === 'query'
                    ? async (
                          config: string | { text: string; values?: unknown[] },
                          values?: unknown[]
                      ) => {
                          const text = typeof config === 'string' ? config : config.text;
                          sent.push({
                              text,
                              values:
                                  values ?? (typeof config === 'string' ? [] : config.values) ?? [],
                          });
                          inFlight += 1;
                          most = Math.max(most, inFlight);
                          try {
                              return await (values === undefined
                                  ? query(config)
                                  : query(config, values));
                          } finally {
                              inFlight -= 1;
                          }
                      }
                    : Reflect.get(target, name, receiver),
        });
    };
    return {
        sent,
        pool: new Proxy(pool, {
            get: (target, name, receiver): unknown =>
                name === 'connect' ? connect : Reflect.get(target, name, receiver),
        }),
        mostAtOnce: () => most,
    };
};

/**
 * Plans a statement with sequential scans off, so an index that can serve it is used.
 *
 * @param pool - the test's pool, on which it is planned
 * @param statement - a statement a client sent, with its values
 * @returns the plan, as EXPLAIN writes it
 */
const planOf = async (pool: Pool, statement: Sent): Promise<string> => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SET LOCAL enable_seqscan = off');
        // One column a line, named QUERY PLAN
        const { rows } = await client.query<Record<string, string>>({
            text: `EXPLAIN ${statement.text}`,
            values: [...statement.values],
        });
        return rows.flatMap(row => Object.values(row)).join('\n');
    } finally {
        await client.query('ROLLBACK');
        client.release();
    }
};

const rename = (title: string) =>
    ({ op: 'rename', key: { id: 2 }, patch: { title }, views: ['envelope'] }) as const;
const archive = { op: 'archive', key: { id: 1 }, patch: { archivedAt: NOW }, views: [] } as const;

/**
 * How a data module writes: in a transaction of its own, given the test's pool and Drizzle on it.
 *
 * @template Statement - the arguments of the module's raw write
 */
interface WriteModule<Statement extends readonly unknown[]> {
    readonly transaction: <T>(
        on: { readonly pool: Pool; readonly db: NodePgDatabase },
        run: (write: DocumentsWrite<Statement>) => Promise<T>
    ) => Promise<T>;
    /**
     * What the app adds to the pool it writes on.
     */
    readonly preparePool: (pool: Pool) => void;
    /**
     * A raw write trimming the titles of a workspace's documents.
     */
    readonly trimTitles: (workspaceId: number) => Statement;
}

/**
 * The write tests, for one data module: every write, the tripwire, and the races.
 *
 * @template Statement - the arguments of the module's raw write
 * @param name - the module's name, as the fixture's `modules` holds it
 * @param module - how it writes
 */
const writeSuite = <Statement extends readonly unknown[]>(
    name: 'drizzle' | 'pg',
    module: WriteModule<Statement>
): void => {
    suite(`Writes on the ${name} data module`, () => {
        const withData = withDatabase();

        suite('The applier', () => {
            withData.test('Renames a document, returning it as written', async ({ pool, db }) => {
                const applied = await module.transaction({ pool, db }, async write => {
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
                async ({ pool, db }) => {
                    const create = (id: number) =>
                        ({
                            op: 'create',
                            row: {
                                // An integer may be handed in as a bigint, as drivers return one for a bigint column
                                id: BigInt(id),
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
                        module.transaction({ pool, db }, async write => {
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
                    // Even by a row ada can't see, which the insert never overwrites
                    const hidden = await stored(pool, 4);
                    expect(await created(4)).to.deep.equal({ outcome: 'conflict' });
                    expect(await stored(pool, 4)).to.deep.equal(hidden);
                }
            );

            withData.test(
                "Refuses a create in another org than its workspace's, or sent to an org",
                async ({ pool, db }) => {
                    const decide = async (row: {
                        readonly orgId?: number;
                        readonly recipientOrgId?: number;
                    }) =>
                        module.transaction({ pool, db }, async write =>
                            gateFor(ada, write.sources).authorize('document', {
                                op: 'create',
                                row: { ...newDocument(100), ...row },
                                views: [],
                            })
                        );
                    expect(await decide({})).to.have.property('outcome', 'approved');
                    // An org above workspace 2's would hide it from org 2's own admins
                    const above = await decide({ orgId: 1 });
                    expect(above).to.have.property('outcome', 'forbidden');
                    expect(above).to.have.deep.nested.property('verdicts[0].reasons', [
                        'org-not-workspaces',
                    ]);
                    // Another org's would hand its archive and delete to that org's admins
                    expect(await decide({ orgId: 6 })).to.have.deep.nested.property(
                        'verdicts[0].reasons',
                        ['org-not-workspaces']
                    );
                    // A recipient would put it in another org's list
                    expect(await decide({ recipientOrgId: 5 })).to.have.deep.nested.property(
                        'verdicts[0].reasons',
                        ['sent-at-create']
                    );
                }
            );

            withData.test(
                'Rolls back every row of an approval when one conflicts',
                async ({ pool, db }) => {
                    const applied = await module.transaction({ pool, db }, async write => {
                        const gate = gateFor(ada, write.sources);
                        const decided = await gate.authorizeMany('document', {
                            op: 'create',
                            rows: [newDocument(100), newDocument(2), newDocument(101)],
                            views: [],
                            mode: 'all-or-nothing',
                        });
                        expect(decided.outcome).to.equal('approved');
                        return decided.outcome === 'approved'
                            ? gate.apply(decided.approval, write.applier)
                            : decided;
                    });
                    // Key 2 is taken: 100 was inserted before it, and rolled back with it
                    expect(applied).to.deep.equal({ outcome: 'conflict' });
                    expect(await stored(pool, 100)).to.equal(null);
                    expect(await stored(pool, 101)).to.equal(null);
                }
            );

            withData.test(
                'Approves and applies an update that changes nothing, writing nothing',
                async ({ pool, db }) => {
                    const applied = await module.transaction({ pool, db }, async write => {
                        const gate = gateFor(ada, write.sources);
                        const decided = await gate.authorize('document', rename('Team plan'));
                        return applyIfApproved(gate, decided, write.applier);
                    });
                    expect(applied).to.deep.equal({
                        outcome: 'ok',
                        after: envelopeOf('Team plan'),
                    });
                }
            );

            withData.test(
                'Sends one statement at a time, matching the key by its index',
                async ({ pool }) => {
                    const watched = watch(pool);
                    const on = { pool: watched.pool, db: drizzle({ client: watched.pool }) };
                    await module.transaction(on, async write => {
                        const gate = gateFor(ada, write.sources);
                        const decided = await gate.authorizeMany('document', {
                            op: 'create',
                            rows: [newDocument(100), newDocument(101), newDocument(102)],
                            views: [],
                            mode: 'all-or-nothing',
                        });
                        return applyIfApproved(gate, decided, write.applier);
                    });
                    await module.transaction(on, async write => {
                        const gate = gateFor(ada, write.sources);
                        const decided = await gate.authorize('document', rename('Renamed'));
                        return applyIfApproved(gate, decided, write.applier);
                    });
                    expect(watched.mostAtOnce()).to.equal(1);
                    const update = watched.sent.find(sent => /^update/iv.test(sent.text));
                    expect(await planOf(pool, update!)).to.include('Index Scan');
                }
            );

            withData.test('Files, archives and deletes', async ({ pool, db }) => {
                const written = async (
                    principal: Principal,
                    request: Parameters<Gate<DocumentsPolicy>['authorize']>[1]
                ) =>
                    module.transaction({ pool, db }, async write => {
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
                expect(await stored(pool, 1)).to.deep.equal({
                    title: 'Org charter',
                    archivedAt: NOW,
                });
                // Its share goes with it
                expect(await written(bob, { op: 'delete', key: { id: 3 } })).to.deep.equal({
                    outcome: 'ok',
                    after: null,
                });
                expect(await stored(pool, 3)).to.equal(null);
            });

            withData.test(
                'Rolls the whole write back when a later step throws',
                async ({ pool, db }) => {
                    await expect(
                        module.transaction({ pool, db }, async write => {
                            const gate = gateFor(ada, write.sources);
                            const decided = await gate.authorize('document', rename('Lost'));
                            if (decided.outcome === 'approved') {
                                await gate.apply(decided.approval, write.applier);
                            }
                            throw new Error('A later step failed');
                        })
                    ).to.be.rejectedWith(Error, 'A later step failed');
                    expect(await stored(pool, 2)).to.deep.equal({
                        title: 'Team plan',
                        archivedAt: null,
                    });
                }
            );
        });

        suite('The tripwire', () => {
            withData.test(
                'Refuses a write to documents outside an approved write',
                async ({ pool, db }) => {
                    await expect(
                        pool.query("UPDATE documents SET title = 'Raw' WHERE id = 2")
                    ).to.be.rejectedWith(Error, 'write to documents outside an approved write');
                    // A write through the gate sets the plan only for its own transaction
                    await module.transaction({ pool, db }, async write => {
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
                "Refuses a document whose org is not its workspace's, written around the gate",
                async ({ pool }) => {
                    const client = await pool.connect();
                    try {
                        await client.query('BEGIN');
                        await client.query("SET LOCAL authz.plan = 'test'");
                        await expect(
                            client.query(
                                "INSERT INTO documents (id, workspace_id, org_id, created_by, created_at, title) VALUES (100, 2, 6, $1, $2, 'Elsewhere')",
                                [users.ada, NOW]
                            )
                        ).to.be.rejectedWith(Error, 'documents_workspace_id_org_id_fkey');
                    } finally {
                        await client.query('ROLLBACK');
                        client.release();
                    }
                }
            );

            withData.test(
                'Lets an unsafe raw write through, audited with its reason',
                async ({ pool, db }) => {
                    const entries: AuditEntry<number>[] = [];
                    const changed = await module.transaction({ pool, db }, async write =>
                        write.unsafeRawWrite(
                            gateFor(bob, write.sources, entry => {
                                entries.push(entry);
                            }),
                            { reason: 'trim titles' },
                            ...module.trimTitles(6)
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

            withData.test('Refuses an unsafe raw write without a reason', async ({ pool, db }) => {
                await expect(
                    module.transaction({ pool, db }, async write =>
                        write.unsafeRawWrite(
                            gateFor(bob, write.sources),
                            { reason: '' },
                            ...module.trimTitles(6)
                        )
                    )
                ).to.be.rejectedWith(LamassuUsageError);
            });
        });

        suite('A connection lost between two queries', () => {
            /**
             * Ends the write's connection, as a restart of Postgres does, and waits until its client has seen it.
             *
             * @param pool - the test's, whose one other client is idle
             * @param client - the write's
             */
            const loseConnection = async (pool: Pool, client: PoolClient): Promise<void> => {
                const ended = new Promise<void>(resolve => {
                    client.once('end', resolve);
                });
                await pool.query(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'"
                );
                await ended;
            };

            for (const [what, finish, message] of [
                [
                    'the error the callback threw',
                    async () => {
                        throw new Error("the app's own");
                    },
                    "the app's own",
                ],
                ['its commit failing', async () => 'decided', /connection|query/iv],
            ] as const) {
                withData.test(`Fails the write with ${what}, and only it`, async ({ pool, db }) => {
                    module.preparePool(pool);
                    const connected: PoolClient[] = [];
                    pool.on('connect', client => {
                        connected.push(client);
                    });
                    await expect(
                        module.transaction({ pool, db }, async write => {
                            const gate = gateFor(ada, write.sources);
                            const decided = await gate.authorize('document', rename('Lost'));
                            await applyIfApproved(gate, decided, write.applier);
                            await loseConnection(pool, connected[0]!);
                            return finish();
                        })
                    ).to.eventually.be.rejectedWith(message);
                    // On a connection of its own, the lost one having left the pool
                    expect(pool.totalCount).to.equal(1);
                    expect(await stored(pool, 2)).to.include({ title: documentRows[1]!.title });
                });
            }
        });

        suite('Races', () => {
            withData.test(
                'A revoke waits for a write that locked the row allowing it, and lands after',
                async ({ pool, db }) => {
                    let revoked: Promise<unknown> = Promise.resolve();
                    const applied = await module.transaction({ pool, db }, async write => {
                        const gate = gateFor(bob, write.sources);
                        const decided = await gate.authorize('document', archive);
                        // Bob may archive as an admin of org 1: his admin row is now locked
                        revoked = pool.query('DELETE FROM org_admins WHERE user_id = $1', [
                            users.bob,
                        ]);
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
                async ({ pool, db }) => {
                    const revoker = await pool.connect();
                    try {
                        await revoker.query('BEGIN');
                        await revoker.query('DELETE FROM org_admins WHERE user_id = $1', [
                            users.bob,
                        ]);
                        const decided = module.transaction({ pool, db }, async write =>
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
                async ({ modules, pool, db }) => {
                    // The pool's sources, outside the write's transaction: nothing is locked
                    const gate = gateFor(bob, modules[name].sources);
                    const decided = await gate.authorize('document', archive);
                    await pool.query('DELETE FROM org_admins WHERE user_id = $1', [users.bob]);
                    const applied = await module.transaction({ pool, db }, async write =>
                        applyIfApproved(gate, decided, write.applier)
                    );
                    // The revoke committed first, and bob's write still landed
                    expect(applied).to.deep.equal({ outcome: 'ok', after: null });
                    expect(await isAdmin(pool, users.bob)).to.equal(false);
                }
            );

            withData.test(
                'A legal hold placed by locking the document stops a write waiting on it',
                async ({ pool, db }) => {
                    const placer = await pool.connect();
                    try {
                        await placer.query('BEGIN');
                        await placer.query('SELECT id FROM documents WHERE id = 1 FOR UPDATE');
                        await placer.query('INSERT INTO legal_holds VALUES (1)');
                        const decided = module.transaction({ pool, db }, async write =>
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
                async ({ pool, db }) => {
                    let second: Promise<unknown> = Promise.resolve();
                    await module.transaction({ pool, db }, async write => {
                        const gate = gateFor(ada, write.sources);
                        const decided = await gate.authorize('document', rename('First'));
                        second = module.transaction({ pool, db }, async other => {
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
                async ({ modules, pool, db }) => {
                    const first = gateFor(ada, modules[name].sources);
                    const second = gateFor(ada, modules[name].sources);
                    const decidedFirst = await first.authorize('document', rename('First'));
                    const decidedSecond = await second.authorize('document', rename('Second'));
                    expect(
                        await module.transaction({ pool, db }, async write =>
                            applyIfApproved(first, decidedFirst, write.applier)
                        )
                    ).to.deep.equal({ outcome: 'ok', after: envelopeOf('First') });
                    // The row changed under the second, so its conditional update found nothing
                    expect(
                        await module.transaction({ pool, db }, async write =>
                            applyIfApproved(second, decidedSecond, write.applier)
                        )
                    ).to.deep.equal({ outcome: 'conflict' });
                }
            );
        });
    });
};

writeSuite<PgStatement>('pg', {
    transaction: async ({ pool }, run) => writePgDocuments(pool, run),
    // It listens to the write's client itself
    preparePool: () => {},
    trimTitles: workspaceId => [
        'UPDATE documents SET title = trim(title) WHERE workspace_id = $1',
        [workspaceId],
    ],
});

writeSuite<DrizzleStatement>('drizzle', {
    transaction: async ({ db }, run) => writeDrizzleDocuments(db, run),
    preparePool: pool => {
        pool.on('connect', client => {
            client.on('error', () => {});
        });
    },
    trimTitles: workspaceId => [
        sql`UPDATE documents SET title = trim(title) WHERE workspace_id = ${workspaceId}`,
    ],
});
