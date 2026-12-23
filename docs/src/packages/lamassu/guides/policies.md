---
description: Write a lamassu policy, with views, allow and deny rules, viewer and row facts, null handling, delegation through visible, code rules, and policies imported from a file.
---

# Writing policies

A policy has two parts. The schema, from `defineSchema`, declares the subject's type, the viewer facts, and each resource's key, columns, row facts and views. The rules, given to `buildPolicy`, say for each view who may see it. This page builds up a policy for documents filed in folders, one piece at a time. Every rule form is listed in the [policy language reference](/packages/lamassu/reference/policy-language).

## Views

A view is a named set of columns, always including the key. A caller asks for views, and gets a row's columns only through the views it was allowed. Views don't imply one another: a document's `body` view can be allowed where its `envelope` isn't, unless a rule says otherwise (see [Delegation](#delegation-with-visible) below).

```ts
import { defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', suspended: 'boolean' },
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
                body: 'string',
                createdBy: 'string',
                archivedAt: 'timestamp?',
            },
            immutable: ['workspaceId', 'createdBy'],
            facts: {
                share: {
                    key: 'id',
                    type: { fields: { views: 'set<string>', expiresAt: 'timestamp?' }, nullable: true },
                    relation: 'keyAndSubject',
                },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: { envelope: ['id', 'title', 'folderId'], body: ['id', 'body'] },
        },
    },
});
```

Column types are `string`, `integer`, `boolean`, `timestamp` (milliseconds since the epoch), `set<string>` and `set<integer>`, each nullable with a trailing `?`. The subject is a `string` or an `integer`.

## Allow and deny rules

Each view has allow rules and deny rules. A row is allowed the view when some allow rule holds and no deny rule does, so a deny rule wins whatever the order. A view with no allow rules allows nothing.

```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', suspended: 'boolean' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string', archivedAt: 'timestamp?' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
        },
    },
});
// ---cut---
const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                ],
                deny: [
                    $.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' }),
                    $.rule('archived', $.not($.isNull($.col('archivedAt'))), { reason: 'archived' }),
                ],
            },
        },
    }),
});
```

A rule's name shows in verdicts, and its optional `reason` is a code you choose that is safe to show the user ("archived", "legal-hold"). A rule is a plain value, so one written once can be used in several views, or in a view and a write.

## Facts

A fact is a value a rule reads that isn't a column of the row. Your loaders supply them, through the gate's `sources`.

- A **viewer fact** depends only on the request: the workspaces the subject belongs to, whether the subject is suspended. Its loader is called at most once per gate.
- A **row fact** is keyed by some of a row's columns: the subject's share of a document, whether a document is under a legal hold, the ancestors of the org a document belongs to. Its loader gets a batch of keys and returns a `{ key, value }` for each, in any order.

A fact's type is a column type or a record of them (`{ fields: {...}, nullable: true }`), read with `$.field(fact, field)`.

```ts
import type { Sources, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string' },
            immutable: ['workspaceId'],
            facts: {
                share: {
                    key: 'id',
                    type: { fields: { views: 'set<string>', expiresAt: 'timestamp?' }, nullable: true },
                    relation: 'keyAndSubject',
                },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: { envelope: ['id', 'title'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => {
        const expiresAt = $.field('share', 'expiresAt');
        return {
            views: {
                envelope: {
                    allow: [
                        $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                        $.rule(
                            'shared',
                            $.and(
                                $.not($.isNull($.fact('share'))),
                                $.in('envelope', $.field('share', 'views')),
                                $.or($.isNull(expiresAt), $.gt(expiresAt, $.now()))
                            )
                        ),
                    ],
                    deny: [$.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' })],
                },
            },
        };
    },
});
declare const db: {
    memberships: (userId: string) => Promise<string[]>;
    shares: (userId: string, ids: readonly string[]) => Promise<{ documentId: string; views: string[]; expiresAt: number | null }[]>;
    heldDocuments: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
};
// ---cut---
const sources: Sources<TypesOfPolicy<typeof policy>> = {
    facts: {
        memberWorkspaces: async ({ subject }) => (subject === null ? [] : db.memberships(subject)),
    },
    resources: {
        document: {
            facts: {
                // An answer for every key: the subject's share, or null for a document with none
                share: async (keys, { subject }) => {
                    const shares = subject === null ? [] : await db.shares(subject, keys.map(key => key.id));
                    const byDocument = new Map(shares.map(share => [share.documentId, share]));
                    return keys.map(key => ({ key, value: byDocument.get(key.id) ?? null }));
                },
                legalHold: async keys => {
                    const held = await db.heldDocuments(keys.map(key => key.id));
                    return keys.map(key => ({ key, value: held.has(key.id) }));
                },
            },
        },
    },
};
```

`legalHold` is required, because a deny rule reads it: leaving it out of `sources` is a compile error, and `createGate` checks it again at run time. `memberWorkspaces` and `share` are read only by allow rules, so they are optional. An allow rule whose fact has no source can't hold, and its verdict says `missing-source`.

Each answer names the key it is for. A query returns its rows in an order of its own, and leaves out the keys it found nothing for, so a loader that returned bare values could give one document's share to another without anyone noticing.

A loader must answer every key it is asked for, once. `null` is an answer, but a missing answer, one for a key it wasn't asked for, a second one for a key, or a value of the wrong type throws `LamassuLoaderError` rather than guessing, and a load that failed stays failed for the rest of the gate's life. An error your loader throws fails the call as it is.

### Tiers

The gate loads facts in a fixed order of **tiers**: viewer facts, then row facts, then delegations, and within each, what only allow rules read before what a deny rule reads. At each tier it loads one fact, in one batch, for the rows whose pending rules still need it. So a row an author rule allows at tier 0 never causes a lookup, and a row that no allow rule could allow is denied before anything only a deny rule reads is loaded for it. `describePolicy(policy)` lists each resource's tiers and each rule's tier.

### Relations

A row fact may declare the relation it is read from: `relation: 'key'` for a table matched on the fact's key columns (legal holds by document id), or `relation: 'keyAndSubject'` for one matched on the subject too (a share to the user). Such a fact is a set (the elements of the matching rows), a nullable record (the one matching row) or a boolean (whether a row matches). A relation is what lets the gate write a rule as SQL, so declare one wherever the fact really is read from a table. See [Scopes and Postgres](/packages/lamassu/guides/scopes).

Your loader then has to answer the way the table would: every share of the subject's, expired or not, since expiry is the rule's to judge. A key that can match no row (a null key column, or a `keyAndSubject` fact with no subject) gets the empty value without a call to the loader.

## Nulls and unknowns

Conditions follow SQL's three-valued logic. A comparison with a null is unknown, `$.isNull` is the only test for null, and `$.not` of unknown is unknown. An unknown always resolves against access: an unknown allow rule doesn't hold, and an unknown deny rule does. So a null, a missing source or a narrower scope can only hide rows.

This is why the `shared` rule above starts with `$.not($.isNull($.fact('share')))`. Without it, a document with no share would make the rule unknown rather than false. The decision is the same (the row is hidden), but its verdict isn't definite, and a delegation to it is unknown rather than false, which matters under a `not` or in a deny rule. Test `isNull` first wherever null should simply mean "no".

A deny rule that reads a nullable value denies when the value is null, which is usually what you want for a hold or a suspension, and occasionally a surprise: `$.lt($.col('expiresAt'), $.now())` as a deny rule hides every row whose `expiresAt` is null. Write `$.and($.not($.isNull(...)), ...)` there too.

## Delegation with `visible`

`$.visible('resource.view', [via])` holds when the principal may see that view of the row the `via` columns point to. It is how one resource's rules follow another's: a document is visible to whoever may see its folder, an attachment to whoever may see its document's body.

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
            columns: { id: 'string', folderId: 'string?', title: 'string', body: 'string', createdBy: 'string' },
            immutable: ['createdBy'],
            views: { envelope: ['id', 'title', 'folderId'], body: ['id', 'body'] },
        },
    },
});
// ---cut---
const policy = buildPolicy(schema, {
    folder: $ => ({
        views: {
            envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] },
        },
    }),
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('inVisibleFolder', $.visible('folder.envelope', ['folderId'])),
                ],
            },
            // The body is visible wherever the envelope is
            body: { allow: [$.rule('envelope', $.visible('document.envelope', ['id']))] },
        },
    }),
});
```

To decide `inVisibleFolder`, the gate loads the folders by key through the folder resource's `load`, in one batch, and decides their envelope with the same principal. Give the folder a `load` in `sources`; without one the delegation is unknown, so the rule can't hold. A delegation to a view of the same row through its own key, like `body` here, loads nothing.

`visible` is true when the target view is allowed, false when it is definitely denied or the row doesn't exist (a null `folderId` points at no row), and otherwise unknown. Delegations must not form a cycle, which `buildPolicy` checks, so how deep a decision goes is fixed by the policy, not the data.

A hierarchy of one resource (a folder's parent folders, an org's parent orgs) isn't a delegation. Make it a row fact, such as the set of a folder's ancestors read from a closure table, and compare it with a viewer fact: `$.intersects($.fact('folderAncestors'), $.fact('sharedFolders'))`.

## Boundary rules

A view may also have `boundary` rules, which stand in for its allow rules when a service acts about a subject (a support tool viewing as a user, a job sending a user their digest). A view without boundary rules allows such a service nothing. Deny rules apply to everyone. See [Principals and services](/packages/lamassu/guides/principals).

## Code rules

`$.unsafeCode(name, { columns, facts }, fn)` is a condition written as a function, for what the language can't say. It declares the columns and facts it reads, gets them typed, and must return a boolean synchronously. Nothing can read inside it, so it is never safe on a stale copy, it widens the SQL filter wherever it appears, and each call that runs it is reported to the audit sink. Prefer the closed language, and keep code rules rare enough that each audit entry is worth reading.

## Importing a policy

`buildPolicy` returns a policy whose `document` is plain data, the same a JSON file holds, frozen. Its JSON Schema is published as `lamassu/policy.schema.json`. A document read from a file is checked and compiled with `definePolicy`:

```ts
declare const isEven: (row: Readonly<Record<string, unknown>>) => boolean;
declare const policyJson: string;
// ---cut---
import { definePolicy } from 'lamassu';

// The text of policy.json, read however your app reads files
const document: unknown = JSON.parse(policyJson);
const policy = definePolicy(document, {
    // Code rules are functions, so they are passed by resource and name
    code: { document: { evenRevision: row => isEven(row) } },
});
```

A policy defined this way is typed loosely (any resource, view or column) and checked the same way at run time. A document names the specification version it is written for (`"lamassu": "0.3"`), and is read only by an implementation of that version. `JSON.parse` keeps the last of two equal keys without a warning, so check text from a source you don't trust for duplicate keys before parsing it.

The Go implementation reads the same documents, so one policy can be shared between services in both languages. See [Go](/packages/lamassu/guides/go).
