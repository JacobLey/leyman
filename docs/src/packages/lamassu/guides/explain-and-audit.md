---
description: Ask lamassu why a row was allowed or denied with explain, show users the reasons, read what describePolicy derived, try a new policy beside the live one, and handle the audit sink's entries.
---

# Explain and audit

## Verdicts

`gate.explain(resource, rows, { views, optional })` returns a verdict for every row and view, in order. It makes the same decisions as `filter`, from the same code, and keeps evaluating every rule until it has an outcome, so it can list every rule that grants a row as well as the one that decided it:

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        facts: { memberWorkspaces: 'set<string>' },
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', workspaceId: 'string', title: 'string', archived: 'boolean' },
                immutable: ['workspaceId'],
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    {
        document: $ => ({
            views: {
                envelope: {
                    allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))],
                    deny: [$.rule('archived', $.is($.col('archived')), { reason: 'archived' })],
                },
            },
        }),
    }
);
const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: () => {},
    sources: { facts: { memberWorkspaces: () => ['w1'] }, resources: {} },
});
// ---cut---
const [verdict] = await gate.explain(
    'document',
    [{ id: 'd2', workspaceId: 'w2', title: 'Minutes', archived: true }],
    { views: ['envelope'] }
);
```

```json
{
    "resource": "document",
    "key": { "id": "d2" },
    "view": "envelope",
    "decision": "deny",
    "decidedBy": { "kind": "deny", "rule": "archived" },
    "definite": true,
    "tier": 0,
    "rules": [
        { "kind": "deny", "rule": "archived", "outcome": "deny" },
        { "kind": "allow", "rule": "member", "outcome": "no" }
    ],
    "reasons": ["archived"]
}
```

- `decidedBy` names the deciding rule, or a kind with no rule: `no-allow` (no allow rule held), `outside-scope` (the view isn't in a delegated or service principal's scope), `unbounded-service`, `needs-fresh-row` (from `fromCopies`), or `not-found` (from `fromKeys` in `require` mode).
- `definite` says whether the decision rests on no unknown: true for every allow, and for a denial by a deny rule that is definitely true, or by allow rules that are all definitely false. A denial because a deny rule was unknown isn't definite.
- `tier` is the tier the decision was made in, 0 before any fact was loaded. `describePolicy` names each tier's fact.
- `rules` lists every deny rule, then every allow (or boundary) rule, in declaration order. An `unknown` outcome lists its causes, `null`, `missing-source` or `outside-scope`, and `missingFacts` names the facts the rule read that had no source.
- `reasons` holds the deciding deny rule's `reason`, or, for `no-allow`, the reasons of the allow rules that have one. They are codes you chose, so they are safe to show the user ("This document is under a legal hold").

`filter` and the other calls stop evaluating a row once it is decided, leaving the rules they didn't need `not-evaluated`, so `explain` costs more: it loads the facts every rule needs. Call it when someone asks why, not on every request. `require` throws `LamassuDeniedError` carrying the verdicts of the rows it denied, as normal mode decided them, with the rules it didn't need left `not-evaluated`.

## What the analyzer derived

`describePolicy(policy)` returns, as plain data, what lamassu derived from the policy:

- `required`: the viewer facts, row facts and loaders a gate must be given, because a deny rule reads them;
- `delegations` and `delegationDepth`: every `visible` edge between views, and the longest chain;
- for each resource, its `tiers` in load order, and for each view, each rule's tier, the columns it reads, whether it is safe on a stale copy (`copySafe`), whether it runs code, and whether its scope is exact, per kind of principal;
- for a resource with writes, each op's columns, the views its decision may read, and its `mayLoseVisibility` reason.

It is the same in every implementation of the specification. A test that snapshots it shows in review when a policy change moves a rule to a later tier, makes a scope inexact, or adds a required source.

## Trying a new policy beside the live one

A policy change can be tried before it is switched on. Build the candidate policy, make a gate for it beside the live one with the same principal and sources, decide the same rows with both, and log where they differ:

```ts
import type { Policy, Sources, TypesOfPolicy } from 'lamassu';
import { buildPolicy, createGate, defineSchema } from 'lamassu';

const live = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: { document: { key: 'id', columns: { id: 'string', title: 'string' }, views: { envelope: ['id', 'title'] } } },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
type Types = TypesOfPolicy<typeof live>;
declare const candidate: Policy<Types>;
declare const sources: Sources<Types>;
declare const rows: Types['resources']['document']['row'][];
declare const log: (message: string, details: unknown) => void;
// ---cut---
const options = {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: () => {},
    sources,
} as const;
const [current, next] = await Promise.all(
    [live, candidate].map(async policy =>
        createGate(policy, options).explain('document', rows, { views: ['envelope'] })
    )
);
for (const [index, verdict] of current!.entries()) {
    if (verdict.decision !== next![index]!.decision) {
        log('the candidate policy decides differently', { was: verdict, would: next![index] });
    }
}
```

Two gates load the facts twice. Try it on a sample of requests, and keep the comparison off the response's path.

## The audit sink

`audit` is required by `createGate`. It receives the calls worth recording, each with the principal and the gate's `now`:

| `kind`                | When                                                                                      | Also holds                   |
| --------------------- | ----------------------------------------------------------------------------------------- | ---------------------------- |
| `unbounded-service`   | a gate is created for an unbounded service                                                | `reason`                     |
| `bypass`              | `unsafeBypass` returns rows unchecked                                                     | `resource`, `keys`, `reason` |
| `unchecked-aggregate` | `unsafeUncheckedAggregate` runs a query the gate can't check                              | `resource`, `reason`         |
| `raw-write`           | `unsafeRawWrite` runs a write the gate didn't decide                                      | `resource`, `reason`         |
| `code-rule`           | a call ran a code rule: once per call and code rule, with the keys of the rows it ran for | `resource`, `rule`, `keys`   |

The sink may be async. Each call awaits it, one entry at a time, so a sink that rejects fails the call: `unsafeBypass` returns its rows, and an unchecked aggregate or raw write runs, only once its entry is accepted. Code-rule entries are written after the call's evaluation, also when the call failed, so a code rule that throws is still recorded.

Reads and writes the gate decides aren't audited: they are the normal path, and there are far more of them. An approved write carries only its op and keys, so record writes at the call site if you need a trail of them; see [Why a write was allowed](/packages/lamassu/guides/why-a-write-was-allowed).
