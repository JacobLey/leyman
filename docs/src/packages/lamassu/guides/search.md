---
description: Gating search results from a search index with lamassu. The index carries coarse access fields that never change, the search query filters on them first, and fromCopies decides each hit, sending what a stale copy can't decide back to be read by key.
---

# Search copies

A search index (Elasticsearch, OpenSearch, Meilisearch, Postgres full text on a separate table) holds copies of rows, updated some time after the rows change. A hit is a copy, so it may be stale: its title edited since, or its document archived. Deciding access on a stale column could show a document that was hidden an hour ago.

Two things make search work with the gate. The index carries a few coarse access fields whose values never change (the document's workspace, its org), and the search query filters on them first, so the hits are mostly documents the user may see. Then `gate.fromCopies` decides each hit using only the rules a stale copy can't get wrong, and sends the hits it can't decide that way back to be read by key.

## Which rules a copy can decide

A rule is copy-safe when a stale copy of the row gives the same answer as the row. That holds when it runs no code rule, and everything it reads is one of these:

- a column declared `immutable` (key columns always are);
- a viewer fact, which the gate loads fresh;
- a row fact keyed only by immutable columns, which the gate also loads fresh;
- a delegation to another resource's view through immutable columns, since the gate loads that row fresh too.

A code rule is never copy-safe, since nothing can tell what it reads, and neither is a delegation to another view of the same row, which reads the copy's own columns.

`fromCopies` evaluates only the copy-safe rules. A hit is denied when a copy-safe deny rule holds, or when no rule could allow it and all of them are copy-safe. It is allowed when a copy-safe allow rule holds and every deny rule is copy-safe and false. Everything else is `recheck`, for the caller to read by key.

That last part matters for deny rules. A deny rule on a column that changes, such as one that hides a document once its `archivedAt` is set, isn't copy-safe, so the gate can never allow a hit from the copy alone: every hit it would allow comes back as `recheck`, and search reads each one again. Write such a rule on a fact keyed by the document's id instead, which the gate loads fresh, here from a database view of the archived documents:

```sql
CREATE VIEW archived_documents AS
SELECT id AS document_id FROM documents WHERE archived_at IS NOT NULL;
```

```ts
import { buildPolicy, defineSchema, describePolicy } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            facts: {
                archived: { key: 'id', type: 'boolean', relation: 'key' },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: { envelope: ['id', 'workspaceId', 'title'] },
        },
    },
});

export const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                ],
                deny: [
                    $.rule('archived', $.is($.fact('archived')), { reason: 'archived' }),
                    $.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' }),
                ],
            },
        },
    }),
});

// Every rule of the envelope, and whether a copy can decide it
const { envelope } = describePolicy(policy).resources.document.views;
const copySafe = [...envelope.deny, ...envelope.allow].map(rule => [rule.name, rule.copySafe]);
```

Check `copySafe` in a test, so a rule changed later to read a mutable column fails there rather than turning search into a read of every hit.

## Searching

The search query filters on the coarse fields before ranking, here the workspaces the user belongs to. Those are a viewer fact the gate loads too, so load them once per request and give the same promise to both:

```ts
import { createGate, unchecked, type AuditEntry } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            facts: {
                archived: { key: 'id', type: 'boolean', relation: 'key' },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: { envelope: ['id', 'workspaceId', 'title'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                ],
                deny: [$.rule('archived', $.is($.fact('archived'))), $.rule('legalHold', $.is($.fact('legalHold')))],
            },
        },
    }),
});
interface Hit {
    id: string;
    workspaceId: string;
    title: string;
    createdBy: string;
}
interface Document extends Hit {
    body: string;
}
declare const searchIndex: {
    search: (text: string, options: { filter: { workspaceId: readonly string[] }; limit: number }) => Promise<Hit[]>;
};
declare const memberWorkspaces: (userId: string) => Promise<string[]>;
declare const loadDocuments: (ids: readonly string[]) => Promise<(Document | null)[]>;
// Those among `ids` that are archived, and those under a legal hold
declare const archivedAmong: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
declare const heldAmong: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
declare const audit: (entry: AuditEntry<string>) => void;
declare const userId: string;
declare const text: string;
// ---cut---
// Loaded once, read by the search filter and by the gate
const workspaces = memberWorkspaces(userId);

const gate = createGate(policy, {
    principal: { kind: 'user', id: userId },
    now: Date.now(),
    audit,
    sources: {
        facts: { memberWorkspaces: async () => workspaces },
        resources: {
            document: {
                load: async keys => unchecked(await loadDocuments(keys.map(key => key.id))),
                facts: {
                    archived: async keys => {
                        const archived = await archivedAmong(keys.map(key => key.id));
                        return keys.map(key => ({ key, value: archived.has(key.id) }));
                    },
                    legalHold: async keys => {
                        const held = await heldAmong(keys.map(key => key.id));
                        return keys.map(key => ({ key, value: held.has(key.id) }));
                    },
                },
            },
        },
    },
});

const hits = await searchIndex.search(text, {
    filter: { workspaceId: await workspaces },
    limit: 50,
});

// Decided from the copies, and loading only facts
const { allowed, recheck } = await gate.fromCopies('document', unchecked(hits), {
    views: ['envelope'],
});
// What a copy can't decide, read by key and decided on the row
const rechecked = await gate.fromKeys('document', recheck, { views: ['envelope'], mode: 'filter' });

// Back in the order the index ranked them
const rank = new Map(hits.map((hit, index) => [hit.id, index]));
const results = [...allowed, ...rechecked.visible].toSorted(
    (a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)
);
```

`fromCopies` needs only a copy's key, the columns of the views asked for, and the columns its copy-safe rules read. It returns the allowed hits with the copy's values: the access decision is fresh, while a title is as fresh as the index. So is the row's existence: a hit on a row deleted since is still `allowed`, until the index drops it. When that matters, read the hits with `fromKeys`. Rows from `fromKeys` come from `load`, so they are current. A `recheck` key whose row is gone counts as denied.

## Choosing the coarse fields

The fields the search query filters on only decide which hits the gate sees. A document the filter leaves out is never shown, and one it lets through is still decided by the gate. So the filter is about what search finds, never about what it may show:

- A field that never changes, such as the workspace a document was created in, filters exactly what it means to, however stale the index is.
- A field that can change, such as the users a document is shared with, makes search miss a document shared a minute ago until the index catches up. It never shows one whose share was removed, since the gate decides that.

The coarse filter also has to cover each way a user may see a document. Here, a document a user wrote in a workspace they have since left is visible to them through `author`, but the workspace filter leaves it out. Add a field for it (`createdBy`, with an `OR` in the search query), or accept that search doesn't find it.

The same split, a coarse filter where the data is and the gate deciding each row, is what the [Postgres translator](/packages/lamassu/guides/scopes) does for queries on the database itself.

## See also

- [Gating reads](/packages/lamassu/guides/reads): which call takes rows from where.
- [Explain and audit](/packages/lamassu/guides/explain-and-audit): a `recheck` verdict and `needs-fresh-row`.
- [Writing policies](/packages/lamassu/guides/policies): immutable columns and row facts.
