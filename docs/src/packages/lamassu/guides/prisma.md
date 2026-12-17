---
description: Using lamassu with Prisma. Rows from findMany go to filter, the Postgres translator's SQL runs through $queryRawUnsafe, nested includes are gated per resource, and writes lock and apply inside an interactive $transaction.
---

# Prisma

Prisma sits below the gate like any other client: it reads rows, and the gate decides which of them the app may use. Nothing here needs a Prisma extension. The rows Prisma returns are marked `unchecked` and handed to the gate, the Postgres translator's SQL runs through Prisma's raw queries, and a write is decided and applied inside an interactive transaction.

The examples use this policy: a folder is visible to members of its workspace, and a document to its author, to members of its workspace, and to anyone who can see its folder. The `prisma` client in them stands for the client Prisma generates from your schema, declared with only the methods the examples call.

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
                workspaceId: 'string',
                folderId: 'string?',
                title: 'string',
                createdBy: 'string',
                createdAt: 'timestamp',
            },
            immutable: ['workspaceId', 'createdBy', 'createdAt'],
            views: { envelope: ['id', 'title', 'folderId', 'createdAt'] },
        },
    },
});

export const policy = buildPolicy(schema, {
    folder: $ => ({
        views: {
            envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] },
        },
    }),
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        return {
            views: {
                envelope: {
                    allow: [author, member, $.rule('inFolder', $.visible('folder.envelope', ['folderId']))],
                },
            },
            writes: {
                target: 'envelope',
                references: {},
                groups: {
                    content: { columns: ['title'], rules: { allow: [author, member] } },
                    filing: { columns: ['folderId'], rules: { allow: [member] } },
                },
                create: { rules: { allow: [member] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member] },
                delete: { allow: [author] },
                ops: {
                    rename: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    file: { groups: ['filing'], after: { keepsVisible: 'envelope' } },
                },
            },
        };
    },
});
```

The model's fields have the policy's column names (`workspaceId`, `createdAt`), with `@map` to the table's own column names where they differ, so a row Prisma returns is a row the gate can read as it is.

## Rows from `findMany`

A `findMany` on the resource's own model returns rows of its own table, every column as stored, which is what `filter` and `require` take. Mark them with `unchecked`, which changes only their type, and hand them to the gate:

```ts
import { createGate, unchecked, type Gate, type TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', folderId: 'string?', title: 'string', createdBy: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'createdBy', 'createdAt'],
            views: { envelope: ['id', 'title', 'folderId', 'createdAt'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
});
interface Document {
    id: string;
    workspaceId: string;
    folderId: string | null;
    title: string;
    createdBy: string;
    createdAt: Date;
}
declare const prisma: {
    document: {
        findMany: (args: { where?: object; orderBy?: object; take?: number }) => Promise<Document[]>;
    };
};
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const folderId: string;
// ---cut---
const rows = await prisma.document.findMany({
    where: { folderId },
    orderBy: { createdAt: 'desc' },
    take: 50,
});
const { visible, deniedCount } = await gate.filter('document', unchecked(rows), {
    views: ['envelope'],
});
```

The gate reads the key, the columns of the views asked for, and every column the views' rules read. A `select` that leaves one of those out fails the call with `LamassuRowError` naming the column, so select at least those, or leave `select` out. A query that filters on a column, as this one does on `folderId`, only narrows what the gate is handed: the gate decides each row either way, and `deniedCount` says how many it dropped.

Prisma returns a `BigInt` field as a `bigint` and a `DateTime` as a `Date`, and the gate takes both as they come, for an `integer` and a `timestamp` column. A `Decimal` field isn't a value the gate knows: map it to a number before the row reaches the gate, or keep it out of the policy's columns. See [Values from a database](/packages/lamassu/guides/reads#values-from-a-database).

## The translator's SQL through `$queryRawUnsafe`

Prisma's query API can't take a `WHERE` clause written as SQL, but its raw queries can. `$queryRawUnsafe(text, ...values)` runs a parameterized query with `$1`, `$2` placeholders, which is what the [Postgres translator](/packages/lamassu/guides/scopes) returns. Despite the name, it is safe with the translator's output: every value is a parameter, and only the SQL text the translator wrote is put in the query. A candidate fetcher for `page` runs the translator's `page` query:

```ts
import { unchecked, type CursorSeal, type Gate, type TypesOfPolicy } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', folderId: 'string?', title: 'string', createdBy: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'createdBy', 'createdAt'],
            views: { envelope: ['id', 'title', 'folderId', 'createdAt'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
});
interface Document {
    id: string;
    workspaceId: string;
    folderId: string | null;
    title: string;
    createdBy: string;
    createdAt: Date;
}
declare const prisma: {
    $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
};
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const cursor: CursorSeal<{ readonly id: string; readonly createdAt: number }>;
declare const after: string | null;
// ---cut---
const translator = createPostgresTranslator(policy, {
    document: {
        table: 'documents',
        columns: {
            workspaceId: 'workspace_id',
            folderId: 'folder_id',
            createdBy: 'created_by',
            createdAt: { column: 'created_at', as: 'timestamptz' },
        },
    },
});

const { visible, nextCursor } = await gate.page('document', {
    views: ['envelope'],
    order: [{ column: 'createdAt', direction: 'desc' }],
    cursor,
    after,
    limit: 50,
    maxFetches: 2,
    fetch: async request => {
        const page = translator.page(request.scope, request);
        return unchecked(await prisma.$queryRawUnsafe<Document[]>(page.text, ...page.values));
    },
});
```

The `page` query selects from the resource's own table, every column under its policy name, so its rows can go to the gate as candidates, as `findMany`'s do. A Prisma field mapped with `@map` to a column of another name is bound the same way in the translator's `columns`, since the raw query reads the table, not the model.

For a query of your own, `where` gives the filter alone. `alias` names the table as your query does, and `firstParameter` numbers the fragment's placeholders after your own:

```ts
import { unchecked, type Gate, type TypesOfPolicy } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', folderId: 'string?', title: 'string', createdBy: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'createdBy', 'createdAt'],
            views: { envelope: ['id', 'title', 'folderId', 'createdAt'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
});
interface Document {
    id: string;
    workspaceId: string;
    folderId: string | null;
    title: string;
    createdBy: string;
    createdAt: Date;
}
declare const prisma: {
    $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
};
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const search: string;
const translator = createPostgresTranslator(policy, {
    document: {
        table: 'documents',
        columns: { workspaceId: 'workspace_id', folderId: 'folder_id', createdBy: 'created_by', createdAt: 'created_at' },
    },
});
// ---cut---
const scope = await gate.scope('document', { views: ['envelope'] });
const inScope = translator.where(scope, { alias: 'd', firstParameter: 2 });

const rows = await prisma.$queryRawUnsafe<Document[]>(
    `SELECT d.id, d.workspace_id AS "workspaceId", d.folder_id AS "folderId", d.title,
            d.created_by AS "createdBy", d.created_at AS "createdAt"
       FROM documents d
      WHERE d.title ILIKE $1 AND ${inScope.text}
      ORDER BY d.created_at DESC
      LIMIT 50`,
    `%${search}%`,
    ...inScope.values
);
const { visible } = await gate.filter('document', unchecked(rows), { views: ['envelope'] });
```

A raw query returns the table's column names, so alias each to the policy's name, as above. It still selects from the resource's own table, one row per document, so `filter` takes its rows.

A query that joins is different. A join can return one row's key next to another row's columns (a share's title on a document's id, say), and the gate would decide on the first row and hand back the second's data. So a join returns only keys, and `fromKeys` loads each row through the resource's `load` before deciding it. In a candidate fetcher, return `{ keys }` instead of rows for the same reason. See [Gating reads](/packages/lamassu/guides/reads).

## Nested includes

An `include` returns rows of other resources inside each parent. Each of those is a row of its own resource, and is gated against that resource's rules: a document inside a folder the user may see isn't visible for that reason alone, unless the policy says so. Gate the parents, then gather every included row across all of them into one `filter` call (one batch of fact loads, rather than one per parent), and put the visible ones back under the visible parents:

```ts
import { unchecked, type Gate, type TypesOfPolicy } from 'lamassu';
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
            columns: { id: 'string', workspaceId: 'string', folderId: 'string?', title: 'string', createdBy: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'createdBy', 'createdAt'],
            views: { envelope: ['id', 'title', 'folderId', 'createdAt'] },
        },
    },
});
const policy = buildPolicy(schema, {
    folder: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
    document: $ => ({
        views: { envelope: { allow: [$.rule('author', $.eq($.col('createdBy'), $.subject()))] } },
    }),
});
interface Document {
    id: string;
    workspaceId: string;
    folderId: string | null;
    title: string;
    createdBy: string;
    createdAt: Date;
}
interface Folder {
    id: string;
    workspaceId: string;
}
declare const prisma: {
    folder: {
        findMany: (args: { where?: object; include: { documents: true } }) => Promise<(Folder & { documents: Document[] })[]>;
    };
};
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const workspaceId: string;
// ---cut---
const folders = await prisma.folder.findMany({
    where: { workspaceId },
    include: { documents: true },
});

const seenFolders = await gate.filter('folder', unchecked(folders), { views: ['envelope'] });
const seenDocuments = await gate.filter(
    'document',
    unchecked(folders.flatMap(folder => folder.documents)),
    { views: ['envelope'] }
);

const tree = seenFolders.visible.map(folder => ({
    ...folder,
    documents: seenDocuments.visible.filter(document => document.folderId === folder.id),
}));
```

The gate returns each row with only its key and the columns of the views it was allowed, so the `documents` Prisma put on each folder doesn't come back from `filter('folder', ...)`, and nothing included reaches the app without passing the gate. Don't hand out `folders` itself, or any include from it.

When a rule delegates to the parent, as `$.visible('folder.envelope', ['folderId'])` does, the gate loads the folder through the folder's `load` and decides it there, whether or not the include returned it. It never reads one row's decision off another row it was handed.

## Writes in a transaction

A write is decided, then applied, and what was decided must still hold when the write commits. The [writes guide](/packages/lamassu/guides/writes) has the reasons; with Prisma, the parts are these:

- An interactive transaction, `prisma.$transaction(async tx => ...)`, which commits when the callback returns and rolls back when it throws.
- A gate made inside it, from loaders that run on `tx` and lock what they read: `FOR UPDATE` on the rows written, `FOR SHARE` on the rows of the facts that allow. Prisma's query API has no lock clause, so these loaders use `tx.$queryRaw`. A gate keeps every row and fact it loads, so a gate made before the transaction would decide on what it read without a lock.
- An applier that writes through `tx`, and returns each row as written, or `null` where it found the row changed.

```ts
import {
    createGate,
    unchecked,
    type Applier,
    type AuditEntry,
    type Sources,
    type TypesOfPolicy,
} from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', folderId: 'string?', title: 'string', createdBy: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'createdBy', 'createdAt'],
            views: { envelope: ['id', 'title', 'folderId', 'createdAt'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        return {
            views: { envelope: { allow: [author, member] } },
            writes: {
                target: 'envelope',
                references: {},
                groups: {
                    content: { columns: ['title'], rules: { allow: [author, member] } },
                    filing: { columns: ['folderId'], rules: { allow: [member] } },
                },
                create: { rules: { allow: [member] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member] },
                delete: { allow: [author] },
                ops: {
                    rename: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    file: { groups: ['filing'], after: { keepsVisible: 'envelope' } },
                },
            },
        };
    },
});
type Types = TypesOfPolicy<typeof policy>;
type DocumentInput = Types['resources']['document']['input'];
interface Document {
    id: string;
    workspaceId: string;
    folderId: string | null;
    title: string;
    createdBy: string;
    createdAt: Date;
}
type Where = Readonly<Record<string, unknown>>;
interface Tx {
    $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
    document: {
        createManyAndReturn: (args: { data: readonly Where[]; skipDuplicates: true }) => Promise<Document[]>;
        updateMany: (args: { where: Where; data: Where }) => Promise<{ count: number }>;
        deleteMany: (args: { where: Where }) => Promise<{ count: number }>;
        findFirst: (args: { where: Where }) => Promise<Document | null>;
    };
}
declare const prisma: { $transaction: <T>(run: (tx: Tx) => Promise<T>) => Promise<T> };
declare const audit: (entry: AuditEntry<string>) => void;
// ---cut---
// The read loaders, run on the transaction and locking what they read
const lockingSources = (tx: Tx): Sources<Types> => ({
    facts: {
        memberWorkspaces: async ({ subject }) => {
            const rows = await tx.$queryRaw<{ workspace_id: string }[]>`
                SELECT workspace_id FROM memberships WHERE user_id = ${subject} FOR SHARE`;
            return rows.map(row => row.workspace_id);
        },
    },
    resources: {
        document: {
            load: async keys => {
                const rows = await tx.$queryRaw<Document[]>`
                    SELECT id, workspace_id AS "workspaceId", folder_id AS "folderId", title,
                           created_by AS "createdBy", created_at AS "createdAt"
                      FROM documents WHERE id = ANY(${keys.map(key => key.id)})
                     ORDER BY id FOR UPDATE`;
                const byId = new Map(rows.map(row => [row.id, row]));
                return unchecked(keys.map(key => byId.get(key.id) ?? null));
            },
        },
    },
});

// Writes each approved row on the transaction, only while it is as the gate decided on it
const applierOn =
    (tx: Tx): Applier<DocumentInput> =>
    async write => {
        const written: (Document | null)[] = [];
        for (const entry of write.rows) {
            if (write.kind === 'create' && 'row' in entry) {
                // ON CONFLICT DO NOTHING: a taken key, perhaps a row the writer can't see, writes nothing
                const [row] = await tx.document.createManyAndReturn({
                    data: [entry.row],
                    skipDuplicates: true,
                });
                written.push(row ?? null);
            } else if (write.kind === 'update' && 'set' in entry) {
                const where = { ...entry.key, ...entry.before };
                if (Object.keys(entry.set).length > 0) {
                    const { count } = await tx.document.updateMany({ where, data: entry.set });
                    if (count === 0) {
                        written.push(null);
                        continue;
                    }
                }
                // Nothing to set, or the row as the update left it
                written.push(await tx.document.findFirst({ where: { ...where, ...entry.set } }));
            } else if ('before' in entry) {
                const { count } = await tx.document.deleteMany({ where: { ...entry.key, ...entry.before } });
                written.push(count === 0 ? null : (entry.before as Document));
            }
        }
        return written;
    };

class Conflict extends Error {}

const rename = async (userId: string, id: string, title: string) => {
    try {
        return await prisma.$transaction(async tx => {
            const gate = createGate(policy, {
                principal: { kind: 'user', id: userId },
                now: Date.now(),
                audit,
                sources: lockingSources(tx),
            });
            const decided = await gate.authorize('document', {
                op: 'rename',
                key: { id },
                patch: { title },
                views: ['envelope'],
            });
            if (decided.outcome !== 'approved') {
                return decided;
            }
            const applied = await gate.apply(decided.approval, applierOn(tx));
            if (applied.outcome === 'conflict') {
                // Throwing rolls back the rows the applier wrote before the conflict
                throw new Conflict();
            }
            return applied;
        });
    } catch (error) {
        if (error instanceof Conflict) {
            return { outcome: 'conflict' } as const;
        }
        throw error;
    }
};
```

What each part of the applier keeps:

- A create only inserts. `createManyAndReturn` with `skipDuplicates` writes `ON CONFLICT DO NOTHING`, and returns no row for a key that is taken. Prisma's `upsert` would overwrite a row the writer may not be able to see, with only the create rules checked. Catching the unique violation (`P2002`) of a `create` returns `null` too, but in Postgres the failed statement aborts the transaction, so nothing after it in the same transaction runs: that only works for the last row.
- An update holds only while the row is as `before`. `updateMany` with every column of `before` in its `where` (a `null` there matches `IS NULL`) updates nothing when another transaction changed the row, and its `count` of 0 becomes `null`. The loader's `FOR UPDATE` makes that rare, and the condition covers a write made with loaders that don't lock.
- An update's `set` may be empty, when the patch holds the values the row already has. Write nothing, and read the row back under the same condition.
- On `conflict`, the rows before the `null` are already written, so the transaction must roll back. Throwing out of the callback does that. A retry starts over with a new transaction and a new gate, since a gate that has applied a write is spent.

`apply` compares what the applier returns, column by column, with what it approved, and throws `LamassuApplyError` on a difference (a `DateTime` Prisma returns as a `Date` compares as its milliseconds). That error throws out of the callback too, so the transaction rolls back.

The [documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents) runs this recipe on the `pg` driver and on Drizzle, with race tests that show which locks hold.
