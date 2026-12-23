---
description: Decide writes with lamassu before they happen (field groups, transitions, moves, references, ops and upserts), then apply them through your own applier, with conflicts, retries, locks and raw writes.
---

# Writes and appliers

A read can be checked after the query, since the gate sees every row before the app does. A write has to be checked before it happens, and on what it will actually do: which columns change, to what, and whether the writer can still see the row afterwards. lamassu decides a write and returns an **approval**. Your **applier** then writes exactly what was approved, with your client or ORM, and the gate checks what it reports writing. The gate never writes.

## Write rules

A resource's rules may return `writes` next to `views`, written with the same kit:

```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        folder: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'workspaceId'] },
        },
        document: {
            key: 'id',
            columns: {
                id: 'string',
                folderId: 'string?',
                workspaceId: 'string',
                title: 'string',
                status: 'string',
                createdBy: 'string',
            },
            immutable: ['workspaceId', 'createdBy'],
            // Columns that hold another row's key: each needs reference rules
            foreignKeys: ['folderId'],
            views: { envelope: ['id', 'title', 'folderId', 'status'] },
        },
    },
});

const policy = buildPolicy(schema, {
    folder: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const seesFolder = $.rule('seesFolder', $.visible('folder.envelope', ['folderId']));
        return {
            views: { envelope: { allow: [author, member] } },
            writes: {
                // A row the writer can't see is one it can't write: not found
                target: 'envelope',
                // Filing a document in a folder needs that folder's envelope
                references: { folderId: { allow: [seesFolder] } },
                // Every column that isn't immutable is in exactly one group
                groups: {
                    content: {
                        columns: ['title'],
                        rules: {
                            allow: [author, member],
                            deny: [$.rule('blank', $.eq($.after('title'), ''), { reason: 'blank-title' })],
                        },
                    },
                    // Leave is decided on the row as it is, enter on the row as the update leaves it
                    filing: { columns: ['folderId'], leave: { allow: [seesFolder] }, enter: { allow: [member] } },
                    status: {
                        columns: ['status'],
                        transitions: [{ from: 'draft', to: 'published', rules: { allow: [author] } }],
                    },
                },
                create: { rules: { allow: [member] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member] },
                delete: { allow: [author] },
                ops: {
                    edit: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    publish: { groups: ['status'], after: { keepsVisible: 'envelope' } },
                    move: { groups: ['filing'], after: { mayLoseVisibility: 'moved' } },
                },
            },
        };
    },
});
```

- Columns are grouped by who may change them, and every column that isn't immutable is in exactly one group, so no column can change without its group's rules. A group has plain `rules` (which may read the new value with `$.after(column)`), a table of allowed `transitions` for one string, integer or boolean column, or `leave` and `enter` rules for a move, read on the row before and after.
- `create`, `update` and `delete` hold the rules every write of that kind needs. `ops` are the named updates a caller asks for, each changing only its groups, so a patch can only hold its op's columns. An op id (`document.edit`, `document.create`, `document.delete`) goes in a principal's scope as a view does.
- Each foreign key has rules deciding which rows a writer may point it at, run whenever a create sets the column or an update changes it to something other than null.
- Each op says what holds for the writer once it is made. `{ keepsVisible: view }` checks the row as the write leaves it, so nobody makes a row they can no longer see by accident. `{ mayLoseVisibility: reason }` allows it, for a hand-off such as moving a document to another team's folder, or archiving it.

The types hold the shape: a column in no group or two, a group with the rules of two forms, an op naming a group that doesn't exist, or a foreign key without reference rules is a compile error. The [policy language reference](/packages/lamassu/reference/policy-language) lists every form.

## Deciding a write

`gate.authorize(resource, request)` decides one write and writes nothing:

```ts
import type { Applier, Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', title: 'string' },
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    {
        document: $ => ({
            views: { envelope: { allow: [] } },
            writes: {
                target: 'envelope',
                references: {},
                groups: { content: { columns: ['title'], rules: { allow: [] } } },
                create: { rules: { allow: [] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [] },
                delete: { allow: [] },
                ops: { edit: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
            },
        }),
    }
);
type Types = TypesOfPolicy<typeof policy>;
declare const gate: Gate<Types>;
declare const applier: Applier<Types['resources']['document']['input']>;
// ---cut---
const decided = await gate.authorize('document', {
    op: 'edit',
    key: { id: 'd1' },
    patch: { title: 'Roadmap, v2' },
    // The views of the written row to return, each of which must allow it
    views: ['envelope'],
});
if (decided.outcome === 'approved') {
    const applied = await gate.apply(decided.approval, applier);
    if (applied.outcome === 'ok') {
        console.log(applied.after.title);
    }
}
```

It returns one of:

| `outcome`   | When                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approved`  | every check allowed it; `approval` holds the exact rows decided on                                                                                            |
| `not-found` | an update or delete of a row that doesn't exist, or that the target view denies, so a refusal never confirms that a row exists                                |
| `forbidden` | a check denied it; `verdicts` holds one for each check that did, named `group:content`, `transition:status`, `reference:folderId`, `after:envelope` and so on |
| `invalid`   | a value can't be written (a column that isn't the op's, a value of the wrong type, a new row missing a column); `column` names it                             |

Every check runs, so `forbidden` lists everything wrong at once, with each rule's outcome and the reasons to show. `invalid` is an answer to report to whoever sent the values, not a mistake in your code, which is why it is returned rather than thrown. A delete returns no row, so its request takes no `views`.

`authorizeMany` decides one op over many keys or new rows, with a required `mode`. `'all-or-nothing'` approves every row or none: not found when any key has no row the writer can target, else forbidden with every denied check. `'permitted-only'` approves the rows allowed, possibly none, and counts the rest in `deniedCount`. A query of any shape can pick which rows to write ("every draft older than a month"), as long as it hands their keys to `authorizeMany`, which decides each one.

### Showing what a user may edit

A page draws its edit button before there is an edit to decide. An empty patch doesn't ask the question: it changes no column, so no group's rules run, and it is `approved` for a user whose every real edit is `forbidden`. Give the permission a view of its own instead, which holds the key and shares its rules with the group, and ask for it as `optional`:

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema, unchecked } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', title: 'string', createdBy: 'string', isPublic: 'boolean' },
            immutable: ['createdBy'],
            views: { envelope: ['id', 'title'], editable: ['id'] },
        },
    },
});

const policy = buildPolicy(schema, {
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const isPublic = $.rule('public', $.is($.col('isPublic')));
        return {
            views: {
                envelope: { allow: [author, isPublic] },
                editable: { allow: [author] },
            },
            writes: {
                target: 'envelope',
                references: {},
                groups: { content: { columns: ['title', 'isPublic'], rules: { allow: [author] } } },
                create: { rules: { allow: [author] }, after: { keepsVisible: 'envelope' } },
                // Which columns each of them may change is up to the groups
                update: { allow: [author, isPublic] },
                delete: { allow: [author] },
                ops: { edit: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
            },
        };
    },
});

declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const documents: { id: string; title: string; createdBy: string; isPublic: boolean }[];
// ---cut---
const { visible } = await gate.filter('document', unchecked(documents), {
    views: ['envelope'],
    optional: ['editable'],
});
for (const { title, views } of visible) {
    console.log(title, views.editable.granted ? '[Edit]' : '');
}
```

The button is a hint. The write is still decided when it is made, on the row as it is by then and on the new value, which a rule that reads `$.after` needs.

### Values the database makes

A create is approved as a whole row, and the applier must write that row, so the database can't fill in a column afterwards. Make the values first, or leave them out of the policy:

- An id is made before the create: a UUID, or the next value of the table's sequence.
- A time, such as `createdAt`, is the `now` the gate was made with, rather than the column's `DEFAULT now()`.
- A column the database keeps up to date itself, such as an `updated_at` set by a trigger, isn't declared in the policy. The gate ignores columns it doesn't know, in the rows an applier returns too. A view can't return such a column, so read it apart.

## Applying it

`gate.apply(approval, applier)` calls your applier once, with every row approved, in order:

- for a create, `{ kind: 'create', rows: [{ key, row }] }`, the new row with every column;
- for an update, `{ kind: 'update', rows: [{ key, set, before }] }`, the columns to set and the row as the gate decided on it;
- for a delete, `{ kind: 'delete', rows: [{ key, before }] }`.

The applier writes them and returns each row as written (a deleted row as it was), or `null` for one it found changed or gone. The gate doesn't trust it. A row that comes back different from what was approved throws `LamassuApplyError`, and a `null` makes `apply` return `{ outcome: 'conflict' }`. Otherwise it returns `{ outcome: 'ok', after }`, with the views the request asked for, built from what the gate decided on rather than from what the applier returned.

```ts
import type { ApplierInput } from 'lamassu';

type Document = { id: string; title: string; folderId: string | null };
declare const client: { query: (text: string, values: readonly unknown[]) => Promise<{ rows: Document[] }> };
// ---cut---
const columns = 'id, title, folder_id AS "folderId"';
// Holds only while the row is as the gate decided on it
const unchanged = 'id = $1 AND title = $2 AND folder_id IS NOT DISTINCT FROM $3';

const one = async (text: string, values: readonly unknown[]): Promise<Document | null> =>
    (await client.query(text, values)).rows[0] ?? null;

const applier = async (write: ApplierInput<Document>): Promise<(Document | null)[]> => {
    const written: (Document | null)[] = [];
    // One statement at a time, on the transaction's client
    if (write.kind === 'create') {
        for (const { row } of write.rows) {
            // Insert only: a taken key may belong to a row the writer can't see
            written.push(
                await one(
                    `INSERT INTO documents (id, title, folder_id) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING RETURNING ${columns}`,
                    [row.id, row.title, row.folderId]
                )
            );
        }
    } else if (write.kind === 'update') {
        for (const { set, before } of write.rows) {
            const was = [before.id, before.title, before.folderId];
            if (Object.keys(set).length === 0) {
                // Nothing to change: read the row back, if it is still as decided
                written.push(await one(`SELECT ${columns} FROM documents WHERE ${unchanged}`, was));
            } else {
                const after = { ...before, ...set };
                written.push(
                    await one(
                        `UPDATE documents SET title = $4, folder_id = $5 WHERE ${unchanged} RETURNING ${columns}`,
                        [...was, after.title, after.folderId]
                    )
                );
            }
        }
    } else {
        for (const { before } of write.rows) {
            written.push(
                await one(`DELETE FROM documents WHERE ${unchanged} RETURNING ${columns}`, [
                    before.id,
                    before.title,
                    before.folderId,
                ])
            );
        }
    }
    return written;
};
```

The gate checks what your applier returns, not what it wrote, so three things are the applier's to get right:

- A create only inserts. It is decided on the new row alone, and its key is never loaded, so the key may already hold a row the writer can't see. Insert, and return `null` when the key is taken (`ON CONFLICT DO NOTHING`). An upsert (`ON CONFLICT DO UPDATE`, an ORM's `upsert` or `save`) would overwrite that row with only the create rules checked.
- An update's `set` may be empty. A patch of the values the row already holds is approved with nothing to set. Write nothing (an ORM may refuse an empty update), and return the row as it is, or `null` if it's no longer as `before`.
- A `conflict` needs a rollback. A `null` comes after the rows before it were written, so a `conflict` from an all-or-nothing approval has written some of them. Run the applier in a transaction, and roll it back when `apply` returns `conflict`.

An approval applies once, and only on the gate that made it. That gate is then **spent**: every later call on it throws `LamassuUsageError`, because the write may have changed facts and rows the gate remembers, and it can't know which. So the next step makes a new gate, and a retry after `conflict` makes a new gate and a new transaction.

## The gap between check and write

Between the decision and the write, the world can change: the row is edited, the membership that allowed the write is revoked, a legal hold is placed. The approval closes part of the gap, since what's written is exactly what was checked, and an applier that writes only `WHERE` the row is still as `before` turns an edited row into a `conflict`.

A revoked fact needs locks. Run the write in a transaction, and make its gate there, from loaders that lock what they read: `FOR UPDATE` on the rows written, `FOR SHARE` on the rows of the facts that allow (a membership, a share, the user's own row). Then a revoke waits for the write to commit, or the write waits for the revoke and decides without it. A gate keeps every row and fact it loads and never loads it again, so a gate made before the transaction began would decide on what it read unlocked.

- Use `FOR SHARE`, not `FOR KEY SHARE`, which lets an `UPDATE` of a column that isn't part of a key (setting `revoked_at`) straight through.
- An absent row can't be locked. A deny fact that is a row's existence, such as a legal hold, is only safe if whoever adds one locks the document first, in the same transaction as the insert.
- Lock the rows written in a fixed order (by key), so two writes of several rows can't deadlock.

The [documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents#writes) is this recipe on Postgres, with pg and with Drizzle, and race tests that show it holds. [Prisma](/packages/lamassu/guides/prisma#writes-in-a-transaction) has the same recipe inside `$transaction`.

## Raw writes

For a write no approval can cover, such as a migration or a backfill, `gate.unsafeRawWrite(resource, { reason }, write)` spends the gate, reports the write and its reason to the audit sink, then runs `write` and returns what it returns. If the sink rejects, the write doesn't run.

To catch a write that skips both the gate and `unsafeRawWrite`, a database trigger can refuse statements outside one. The demo's applier sets a transaction-local setting before it writes, and a statement trigger on `documents` refuses any write without it. It catches forgetting, not malice: code with a connection can always set it.

## Upserts

`{ op: 'upsert', row, onConflict: { op, patch } }` is a create when the key is free and the named update when it isn't, each with its own rules, never both. The resource names the key column it is scoped by, `upsert: { scopedBy }`, a foreign key such as the folder or workspace a row belongs to, and that reference is decided first, so a writer who may not write under that key learns nothing about whether the row exists. The approval names the op it took.

Postgres row-level security gets this wrong both ways. `INSERT ... ON CONFLICT DO UPDATE` checks the insert policy on the proposed row [even when the update path runs](https://www.postgresql.org/docs/current/sql-createpolicy.html), so someone who may only update can't upsert, and `ON CONFLICT DO NOTHING` against a row the writer can't see does nothing, which says the row is there.

## Principals that write

A write is decided as a read is, with each check a unit: an unknown allow rule doesn't hold, and an unknown deny rule does. A `service` principal plays its subject's allow rules in a write, not its boundary rules, within its own scope, so it writes nothing the user couldn't. An `unbounded-service` is allowed unless a deny rule holds, for ops in its scope, which suits a service writing its own records. A delegated principal writes only the ops its scope lists. See [Principals and services](/packages/lamassu/guides/principals).

Writes have no `explain`. [Why a write was allowed](/packages/lamassu/guides/why-a-write-was-allowed) covers what you can learn about an approval, and what to log.
