---
description: The four kinds of lamassu principal (users, agents acting for a user, services acting about a user, and unbounded services), their scopes, boundary rules, closeScope, and how each is audited.
---

# Principals and services

A gate is created for one principal: who is asking. Most requests come from a signed-in user, but an app also serves agents and API keys acting for a user, support tools and jobs acting about a user, and jobs that act for no user at all (an indexer, a retention job). Each kind decides with different rules:

| `principal`                                          | Subject | Rules in play per view                                      |
| ---------------------------------------------------- | ------- | ----------------------------------------------------------- |
| `{ kind: 'user', id }`                               | `id`    | the view's allow rules                                      |
| `{ kind: 'delegated', user, agent, scope }`          | `user`  | the view's allow rules, only for views in `scope`           |
| `{ kind: 'service', name, about, scope }`            | `about` | the view's `boundary` rules, only for views in `scope`      |
| `{ kind: 'unbounded-service', name, reason, scope }` | none    | none: every view in `scope` is allowed unless a rule denies |

Deny rules apply to every kind. The subject is what `$.subject()` reads and what every loader gets as `subject`; it is `null` only for an unbounded service, so write loaders that handle it. A principal has exactly the fields of its kind: a `user` with a `scope`, say, fails `createGate` with `LamassuUsageError` rather than keep the user's full rights. `name`, `agent` and `reason` must hold more than white space.

## Scopes

A `scope` lists what a delegated or service principal may use: view ids (`document.envelope`) and write op ids (`document.create`, `document.delete`, `document.rename`). A view outside the scope is denied before any rule runs, and a write op outside it is forbidden. An id that isn't a view or op of the policy is a `LamassuUsageError`.

A scope also applies at every delegation hop. When a document's envelope is allowed through `$.visible('folder.envelope', ['folderId'])` and `folder.envelope` isn't in the scope, that delegation is unknown, so it can only hide rows: an agent can never see more than the user it acts for, even through a deny rule or a `not`. The other side of this is that a scope that lists `document.envelope` alone sees less than the user does through it. `closeScope(policy, ids)` returns the ids listed and every view they reach through `visible`, for a scope that grants them in full:

```ts
import { buildPolicy, closeScope, createGate, defineSchema } from 'lamassu';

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
            columns: { id: 'string', folderId: 'string?', title: 'string', createdBy: 'string' },
            immutable: ['createdBy'],
            views: { envelope: ['id', 'title', 'folderId'] },
        },
    },
});
const policy = buildPolicy(schema, {
    folder: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('inVisibleFolder', $.visible('folder.envelope', ['folderId'])),
                ],
            },
        },
    }),
});
declare const sources: import('lamassu').Sources<import('lamassu').TypesOfPolicy<typeof policy>>;
// ---cut---
const scope = closeScope(policy, ['document.envelope']);
// ['document.envelope', 'folder.envelope']

const gate = createGate(policy, {
    principal: { kind: 'delegated', user: 'ada', agent: 'calendar-assistant', scope },
    now: Date.now(),
    audit: () => {},
    sources,
});
```

A scope is never closed for you, so the list you pass is always exactly what the principal reaches, and a reviewer reading the code sees it. Close it in your own code where you mean to grant the views in full, as above.

## Delegated principals

A delegated principal is an agent or API key acting for a user. It plays the user's allow rules, so it has the user's current rights (a revoked membership is gone for the agent too), cut down to its scope. How such a grant is made, named or revoked is your app's design; the gate enforces "this agent may use these views and ops for this user" and nothing more.

## Services acting about a user

A `service` principal acts about a subject without being them: a support tool viewing a user's documents, a job that emails a user their digest. Such a service plays each view's **boundary** rules instead of its allow rules. Boundary rules say which rows the subject could plausibly be near, which can be wider than the subject's own rights (every document in the subject's workspaces, including ones shared away from them) or narrower (only envelopes, never bodies). A view with no boundary rules allows a service nothing, so a sensitive view stays closed to services until you write rules for it.

```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', body: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'], body: ['id', 'body'] },
        },
    },
});
// ---cut---
const policy = buildPolicy(schema, {
    document: $ => {
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        return {
            views: {
                envelope: { allow: [author, member], boundary: [author, member] },
                // A service never reads a body: no boundary rules
                body: { allow: [author] },
            },
        };
    },
});
```

A "view as" support tool is a `service` about the user, with a scope that lists views and no write ops. `checkBoundaryCoversAllow` from `lamassu/testing` checks that a service acting about a subject sees at least what the subject does, where that is what you mean. See [Testing policies](/packages/lamassu/guides/testing).

In a write, a service plays its subject's allow rules rather than its boundary rules, within its scope, so it writes nothing the user couldn't. See [Writes and appliers](/packages/lamassu/guides/writes#principals-that-write).

## Unbounded services

An `unbounded-service` acts for no user: a search indexer, a retention job, a service writing its own records. It has no subject and no rules in play, so every view in its scope is allowed unless a deny rule holds. It needs a `reason`, and `createGate` reports it to the audit sink, once per gate, as `{ kind: 'unbounded-service', principal, reason, now }`. Keep its scope to exactly the views and ops it uses.

The audit sink may be async. For an unbounded service every call awaits that first entry before doing anything else, so a sink that rejects fails every call of the gate, and one that throws fails `createGate`.

Rules can't tell two services apart, since neither kind's `name` is something a rule reads. Where two services share a table and must see different rows, give each its own scope, or its own view.
