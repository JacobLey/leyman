---
description: Sharing a document by link with lamassu, for callers who aren't signed in. A sentinel subject that no user has, and a viewer fact of the documents the presented link opens.
---

# Links and anonymous callers

A share link opens a document for whoever holds it (a colleague without an account, a reviewer outside the org), without signing in. The gate needs a principal and a subject all the same, and the rules need a way to tell which documents the link opens.

Both fit in the policy as it is, with no special kind of principal. The caller is a `user` whose id is a sentinel no real user has, and the link is a viewer fact: the set of documents the presented token opens.

## The policy

The rule that a link grants reads a viewer fact, `linkDocuments`, as any other rule reads a membership:

```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', linkDocuments: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', body: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            facts: { legalHold: { key: 'id', type: 'boolean', relation: 'key' } },
            views: { envelope: ['id', 'title'], body: ['id', 'title', 'body'] },
        },
    },
});

export const policy = buildPolicy(schema, {
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const link = $.rule('link', $.in($.col('id'), $.fact('linkDocuments')));
        const legalHold = $.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' });
        return {
            views: {
                envelope: { allow: [author, member, link], deny: [legalHold] },
                body: { allow: [author, member, link], deny: [legalHold] },
            },
        };
    },
});
```

The link rule compares a column with a viewer fact, so its [scope](/packages/lamassu/guides/scopes) is exact: the translator writes it as `id = ANY($1)`, with the set as one parameter, and an empty set folds to false. Deny rules apply to a link as to everyone, so a document under a legal hold stays hidden whoever holds a link to it.

## The sentinel subject

A principal has a subject, and the subject is a value of the policy's type, here a string. An anonymous caller gets one that no real user can have: if user ids are UUIDs, `'anonymous'` can't be one. Every rule and fact that reads the subject then finds nothing for it. `author` compares `createdBy` with a subject no row was created by, the membership loader finds no rows for it, and a `keyAndSubject` fact (a share to the user) matches no row of its table.

Don't use `null` for this. Only an [unbounded service](/packages/lamassu/guides/principals) has no subject, and it is allowed everything its scope lists unless a deny rule holds, which is the opposite of what a link should get.

## Loading the fact from the token

A gate is made per request, so its sources can be too. The link's token comes with the request, and the viewer fact's loader closes over it:

```ts
import { createGate, type AuditEntry } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', linkDocuments: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', body: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            facts: { legalHold: { key: 'id', type: 'boolean', relation: 'key' } },
            views: { envelope: ['id', 'title'], body: ['id', 'title', 'body'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => {
        const link = $.rule('link', $.in($.col('id'), $.fact('linkDocuments')));
        const legalHold = $.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' });
        return {
            views: {
                envelope: { allow: [link], deny: [legalHold] },
                body: { allow: [link], deny: [legalHold] },
            },
        };
    },
});
declare const request: { readonly userId: string | null; readonly linkToken: string | null };
declare const audit: (entry: AuditEntry<string>) => void;
declare const memberWorkspaces: (userId: string) => Promise<string[]>;
// The documents a token opens: its hash's rows in document_links that haven't expired at `now`
declare const documentsForLink: (token: string, now: number) => Promise<string[]>;
// The documents among `ids` under a legal hold
declare const legalHolds: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
// ---cut---
const anonymous = 'anonymous';

const gate = createGate(policy, {
    principal: { kind: 'user', id: request.userId ?? anonymous },
    now: Date.now(),
    audit,
    sources: {
        facts: {
            memberWorkspaces: async ({ subject }) =>
                subject === anonymous || subject === null ? [] : memberWorkspaces(subject),
            linkDocuments: async ({ now }) =>
                request.linkToken === null ? [] : documentsForLink(request.linkToken, now),
        },
        resources: {
            document: {
                facts: {
                    legalHold: async keys => {
                        const held = await legalHolds(keys.map(key => key.id));
                        return keys.map(key => ({ key, value: held.has(key.id) }));
                    },
                },
            },
        },
    },
});

const opened = await gate.read('document', { id: 'd1' }, { views: ['body'] });
```

A link that expires is judged in the loader, against the gate's `now` that every loader is given. A viewer fact may apply time itself, since the scope reads the value the gate loaded rather than a table (a row fact can't: its loader must answer what its table holds, so the rule reads the expiry instead). Store a hash of each token rather than the token, and look the hash up.

A signed-in user who opens a link gets the same fact with their own id, so they see what they see anyway, plus what the link opens. Nothing in the policy changes.

`read` answers `{ found: false }` both for a document that doesn't exist and for one the link doesn't open, so a guessed id tells the caller nothing.

## Capping what a link can open

The policy above lets a link open every view whose rules include `link`. To make sure an anonymous caller can never get more than a document's envelope, whatever the rules say, make it a `delegated` principal, acting for the sentinel subject, with a scope of the views a link may ever get:

```ts
import type { Principal } from 'lamassu';
// ---cut---
const principal: Principal<string> = {
    kind: 'delegated',
    user: 'anonymous',
    agent: 'share-link',
    scope: ['document.envelope'],
};
```

A view outside the scope is denied before any rule runs, `outside-scope` in its verdict. A link that should open bodies too lists `document.body`. Each view a link may open can also have its own fact, such as `linkBodies`, loaded from the views the link row grants.

## See also

- [Principals and services](/packages/lamassu/guides/principals): every kind of principal, and scopes.
- [Writing policies](/packages/lamassu/guides/policies): viewer facts and row facts.
- [Group shares](/packages/lamassu/guides/group-shares): sharing with a group of users rather than by link.
