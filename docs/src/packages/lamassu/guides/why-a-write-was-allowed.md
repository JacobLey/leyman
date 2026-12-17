---
description: Finding out why lamassu approved a write. Writes have no explain call; what a refusal and an approval carry, what to log at the call site, explaining the target and after views before apply, and reproducing a decision in a test.
---

# Why a write was allowed

Reads have `gate.explain`, which evaluates every rule for a row and view and returns a verdict naming the rule that decided it. Writes have no such call. When someone asks why a user was able to rename or archive a document, the answer has to be put together from what the gate does report, which is less for an approval than for a refusal.

This page lists what each outcome carries, and what to record so that question can be answered later.

## What a decision carries

`authorize` and `authorizeMany` return one of four outcomes:

| Outcome     | Carries                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `approved`  | the approval: `resource`, `op` (for an upsert, the op it took), `kind` (`create`, `update` or `delete`) and the `keys` it writes |
| `forbidden` | a verdict for every check that denied the write                                                                                  |
| `not-found` | nothing, so a refusal never says whether the row exists                                                                          |
| `invalid`   | the `column` whose value can't be written, and a message                                                                         |

A refusal is the well-explained case. Every check of a write is decided, so `forbidden` lists everything wrong with it at once, and each verdict is a view's verdict with the `op` and the `check` that denied it (`group:content`, `reference:folderId`, `after:envelope`, `view:envelope` and so on): the deciding rule or `no-allow`, whether it is definite, the tier, every rule's outcome, and the reasons safe to show the user. For a member who may see a document but isn't an editor of its workspace:

```json
{
    "outcome": "forbidden",
    "verdicts": [
        {
            "check": "group:content",
            "resource": "document",
            "key": { "id": "d1" },
            "op": "rename",
            "decision": "deny",
            "decidedBy": { "kind": "no-allow" },
            "definite": true,
            "tier": 2,
            "rules": [
                { "kind": "allow", "rule": "author", "outcome": "no" },
                { "kind": "allow", "rule": "editor", "outcome": "no" }
            ],
            "reasons": []
        }
    ]
}
```

An approval says only which op on which keys was approved. It doesn't name the rule that allowed each check, and the audit sink receives nothing for it: the sink gets an entry for a write only when its evaluation ran a code rule, or for `unsafeRawWrite`. See [Explain and audit](/packages/lamassu/guides/explain-and-audit) for every entry the sink receives.

## What to record

Since the gate keeps no record of an approved write, the call site does. What it has is enough to decide the write again later:

- the principal, and the gate's `now`;
- the request: the op, the key or new row, and the patch;
- the approval's `op`, `kind` and `keys`;
- which policy decided it, as a hash of `policy.document`, which is plain data.

```ts
import type { AuditEntry, Gate, Principal, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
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
                groups: { content: { columns: ['title'], rules: { allow: [author, member] } } },
                create: { rules: { allow: [member] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member] },
                delete: { allow: [author] },
                ops: { rename: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
            },
        };
    },
});
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const principal: Principal<string>;
declare const now: number;
declare const log: { info: (message: string, fields: object) => void };
// ---cut---
// Once, at startup: names the policy in every log line
const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(policy.document))
);
const policyVersion = new Uint8Array(digest).toHex();

const request = {
    op: 'rename',
    key: { id: 'd1' },
    patch: { title: 'Plan, v2' },
    views: ['envelope'],
} as const;
const decided = await gate.authorize('document', request);
if (decided.outcome === 'approved') {
    log.info('write approved', { principal, now, request, approval: decided.approval, policyVersion });
}
```

With these, a test can rebuild the decision: the same policy, the same principal and `now`, and the facts as they were (see below).

## Explaining the target and `after` views

Some checks of a write are views: the `target` view the writer must be allowed on the row as it is, the op's `keepsVisible` view on the row as the write leaves it, and the views asked for back. `gate.explain` gives a full verdict for each, as it does for any read. Call it before `apply`, since a gate that has applied a write is spent and refuses every later call:

```ts
import type { Gate, TypesOfPolicy, Unchecked } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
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
            },
        },
    }),
});
type Types = TypesOfPolicy<typeof policy>;
declare const gate: Gate<Types>;
interface Document {
    id: string;
    workspaceId: string;
    title: string;
    createdBy: string;
}
// The row as the data module returns it
declare const current: Unchecked<Document>;
declare const patched: Document;
// ---cut---
// The target view, on the row as it is
const [target] = await gate.explain('document', [current], { views: ['envelope'] });
// The keepsVisible view, on the row as the rename leaves it
const [after] = await gate.explain('document', [patched], { views: ['envelope'] });
```

`target` might read `decidedBy: { kind: 'allow', rule: 'member' }`, every rule's outcome beside it. A write decides a view as a read does, so `explain` makes the same decisions as the write's own view checks, from the same facts, which the gate loaded once and keeps. The exception is a `service` principal: a read plays its boundary rules, and a write its subject's allow rules, so for a service, explain the views on a gate for a `user` principal with the subject's id. The write's own rule sets (`create`, `update` and `delete`, each group's rules, each reference's) aren't views, and `explain` can't evaluate them.

`describePolicy` says which views and columns each op's decision may read:

```ts
import { describePolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', title: 'string', createdBy: 'string' },
            immutable: ['createdBy'],
            views: { envelope: ['id', 'title'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        return {
            views: { envelope: { allow: [author] } },
            writes: {
                target: 'envelope',
                references: {},
                groups: { content: { columns: ['title'], rules: { allow: [author] } } },
                create: { rules: { allow: [author] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author] },
                delete: { allow: [author] },
                ops: { rename: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
            },
        };
    },
});
// ---cut---
const rename = describePolicy(policy).resources.document.writes?.ops.rename;
// { columns: ['title'], views: ['document.envelope'] }
```

An op whose `after` is `mayLoseVisibility` has its reason there as well, so the ops that may hand a row away are listed in one place.

## Reproducing a decision in a test

The rules that approved a write can be found by deciding it again with one fact changed at a time. `memorySources` gives loaders over values in memory, so a test sets up the facts the log recorded, checks that the write is approved, then takes a fact away. When the write turns `forbidden`, its verdicts name the check that now denies it and every rule's outcome, which shows which grant the approval rested on:

```ts
import { createGate } from 'lamassu';
import { memorySources } from 'lamassu/testing';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', editorWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const editor = $.rule('editor', $.in($.col('workspaceId'), $.fact('editorWorkspaces')));
        return {
            views: { envelope: { allow: [author, member] } },
            writes: {
                target: 'envelope',
                references: {},
                groups: { content: { columns: ['title'], rules: { allow: [author, editor] } } },
                create: { rules: { allow: [editor] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member] },
                delete: { allow: [author] },
                ops: { rename: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
            },
        };
    },
});
// ---cut---
const rows = [{ id: 'd1', workspaceId: 'w1', title: 'Plan', createdBy: 'ada' }];

const decide = async (facts: { memberWorkspaces: string[]; editorWorkspaces: string[] }) => {
    const { sources } = memorySources(policy, { facts, resources: { document: { rows } } });
    const gate = createGate(policy, {
        principal: { kind: 'user', id: 'bob' },
        now: 0,
        audit: () => {},
        sources,
    });
    return gate.authorize('document', {
        op: 'rename',
        key: { id: 'd1' },
        patch: { title: 'Plan, v2' },
        views: ['envelope'],
    });
};

// As logged: approved
await decide({ memberWorkspaces: ['w1'], editorWorkspaces: ['w1'] });
// Without the editor role: forbidden by group:content, `author` and `editor` both `no`
await decide({ memberWorkspaces: ['w1'], editorWorkspaces: [] });
```

Taking away a fact the `target` view reads gives `not-found` rather than `forbidden`, since a write never tells the writer about a row it can't see. Explain that view with `explain` instead, as above.

## See also

- [Writes and appliers](/packages/lamassu/guides/writes): checks, outcomes and the applier.
- [Explain and audit](/packages/lamassu/guides/explain-and-audit): verdicts, reasons and the audit sink.
- [Testing policies](/packages/lamassu/guides/testing): the test kit and `memorySources`.
