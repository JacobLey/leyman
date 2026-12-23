---
description: Test a lamassu policy and the data layer around it with lamassu/testing (in-memory sources, a who-can-see-what report, and checks for candidate queries, counts, relational loaders, a reference model and view implications) under any test runner.
---

# Testing policies

The gate checks every row it is handed, but it can't check the code around it: a candidate query that misses rows, a count that disagrees with the list, a loader that answers differently from the table the SQL reads, or a policy that doesn't say what you meant. `lamassu/testing` checks those. Each check is a plain async function that throws `LamassuCheckError`, listing every failure, so it runs under any test runner, and inside a fast-check property.

## Loaders in memory

`memorySources(policy, world)` gives loaders over values held in memory, and a log of every call they answer. A world holds viewer fact values, and per resource its rows and each row fact's value by key. A fact left out has no source, and a key left out of a row fact is unanswered, which fails the gate closed.

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';
import { memorySources } from 'lamassu/testing';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        facts: { memberWorkspaces: 'set<string>' },
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
                immutable: ['workspaceId', 'createdBy'],
                facts: { legalHold: { key: 'id', type: 'boolean', relation: 'key' } },
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    {
        document: $ => ({
            views: {
                envelope: {
                    allow: [
                        $.rule('author', $.eq($.col('createdBy'), $.subject())),
                        $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                    ],
                    deny: [$.rule('legalHold', $.is($.fact('legalHold')))],
                },
            },
        }),
    }
);
// ---cut---
const rows = [
    { id: 'd1', workspaceId: 'w1', title: 'Roadmap', createdBy: 'bob' },
    { id: 'd2', workspaceId: 'w2', title: 'Minutes', createdBy: 'ada' },
];
const { sources, log } = memorySources(policy, {
    facts: { memberWorkspaces: ['w1'] },
    resources: {
        document: {
            rows,
            facts: {
                legalHold: [
                    { key: { id: 'd1' }, value: false },
                    { key: { id: 'd2' }, value: true },
                ],
            },
        },
    },
});
const gate = createGate(policy, { principal: { kind: 'user', id: 'ada' }, now: 0, audit: () => {}, sources });
await gate.filter('document', rows, { views: ['envelope'] });
// log: what was loaded, in order, and for which keys
```

The log is part of what the specification fixes, so a test can assert how many batches a page costs, and that a row decided by its columns caused no lookup.

## Who can see what

`accessReport` writes who can see what as a Markdown table, a row per row and a column per principal, each cell the views granted. Commit it, and assert in a test that the policy still writes it: every change of access then shows in review as a changed cell.

```ts
import type { GateOptions, Sources, TypesOfPolicy } from 'lamassu';
import { buildPolicy, closeScope, defineSchema } from 'lamassu';
import { accessReport } from 'lamassu/testing';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: { key: 'id', columns: { id: 'string', title: 'string' }, views: { envelope: ['id', 'title'] } },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
type Types = TypesOfPolicy<typeof policy>;
declare const sources: Sources<Types>;
declare const rows: Types['resources']['document']['row'][];
// ---cut---
const report = await accessReport({
    policy,
    gateOptions: { now: 0, audit: () => {}, sources },
    principals: {
        ada: { kind: 'user', id: 'ada' },
        bob: { kind: 'user', id: 'bob' },
        "ada's agent": { kind: 'delegated', user: 'ada', agent: 'assistant', scope: closeScope(policy, ['document.envelope']) },
        indexer: { kind: 'unbounded-service', name: 'indexer', reason: 'search index', scope: ['document.envelope'] },
    },
    resource: 'document',
    views: ['envelope'],
    rows,
});
```

For two documents, where ada is a member of the workspace of both and bob wrote the second, it writes:

```text
| id | ada | bob | ada's agent | indexer |
| --- | --- | --- | --- | --- |
| "d1" | envelope | - | envelope | envelope |
| "d2" | envelope | envelope | envelope | envelope |
```

The [documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents#who-can-see-what) keeps such a table in its README, checked by a test.

## The checks

| Check                      | Fails when                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `checkCandidates`          | a candidate fetcher, fetched to its end, misses a row the gate allows, repeats one, or returns one an exact scope rules out          |
| `checkExactCount`          | `countExact`'s count differs from the rows the gate allows                                                                           |
| `checkRelation`            | a relational fact's loader answers other than what its relation's rows hold (a set's elements, the one record, whether a row exists) |
| `compareWithReference`     | the gate and a reference model you write apart from the policy decide a row and view differently                                     |
| `checkImplies`             | a row allowed one view (`body`) isn't allowed another (`envelope`)                                                                   |
| `checkBoundaryCoversAllow` | a service acting about a subject sees less than the subject does                                                                     |

`checkCandidates`, `checkExactCount` and `checkRelation` hold a data layer to the policy, so run them against a real database seeded with rows that cover your rules: every principal, a null key, an expired share, a row under a hold. [pg-dolly](/packages/pg-dolly/) gives each test a fresh Postgres database, cloned from a template built once from your schema.

```ts
import type { CandidateFetcher, Gate, RowFactLoader, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
import { checkCandidates, checkExactCount, checkRelation } from 'lamassu/testing';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', title: 'string' },
                facts: { legalHold: { key: 'id', type: 'boolean', relation: 'key' } },
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [], deny: [$.rule('legalHold', $.is($.fact('legalHold')))] } } }) }
);
type Types = TypesOfPolicy<typeof policy>;
declare const gate: Gate<Types>;
declare const everyDocument: Types['resources']['document']['row'][];
declare const fetchDocuments: CandidateFetcher<Types, 'document'>;
declare const countDocuments: (scope: import('lamassu').Scope) => Promise<number>;
declare const loadLegalHolds: RowFactLoader<Types, 'document', 'legalHold'>;
// ---cut---
// The fetcher, walked to its end, returns every row the gate allows (and no other, when the scope is exact)
await checkCandidates({ policy, gate, resource: 'document', views: ['envelope'], rows: everyDocument, fetch: fetchDocuments });

// The count query counts exactly the rows the gate allows
await checkExactCount({ gate, resource: 'document', views: ['envelope'], rows: everyDocument, count: countDocuments });

// The loader answers what the legal_holds rows the test seeded hold, including keys with no row
await checkRelation({
    policy,
    resource: 'document',
    fact: 'legalHold',
    load: loadLegalHolds,
    relation: [{ key: { id: 'd2' } }],
    keys: [{ id: 'd1' }, { id: 'd2' }],
});
```

`checkCandidates` walks the fetcher as `page` does, so it takes one that returns `{ keys }` too. For an ordered page, check the fetcher with each `order` it serves, passed as `page` takes it: the check then also fails for candidates out of that order, which the gate itself doesn't notice.

`checkRelation` compares the values rules read, so a time as a `Date` or as its milliseconds, or fields the fact doesn't declare, make no difference. It also fails when a record or boolean fact's relation holds two rows for one key, which an exact scope can't read as one.

A reference model is a function you write from what the policy should mean, not from its rules: "ada sees documents in her workspaces, and those she wrote, unless they are held". `compareWithReference` runs the gate and the model over the same rows and reports every row and view they disagree on. Written apart from the rules, it catches a rule that says something other than what was meant.

## Properties over every principal

`arbitraryPrincipal(policy, subjects)`, from `lamassu/testing/arbitrary`, draws principals of every kind, with scopes over the policy's views. It needs `fast-check`, an optional peer dependency. A property can then state what must hold for any principal, such as an agent never seeing more than its user:

```ts
import type { Sources, TypesOfPolicy } from 'lamassu';
import { buildPolicy, createGate, defineSchema } from 'lamassu';
import { arbitraryPrincipal } from 'lamassu/testing/arbitrary';
import fc from 'fast-check';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: { key: 'id', columns: { id: 'string', title: 'string' }, views: { envelope: ['id', 'title'] } },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
type Types = TypesOfPolicy<typeof policy>;
declare const sources: Sources<Types>;
declare const rows: Types['resources']['document']['row'][];
// ---cut---
await fc.assert(
    fc.asyncProperty(arbitraryPrincipal(policy, fc.constantFrom('ada', 'bob')), async principal => {
        if (principal.kind !== 'delegated') {
            return;
        }
        const options = { now: 0, audit: () => {}, sources };
        const agent = await createGate(policy, { ...options, principal }).filter('document', rows, { views: ['envelope'] });
        const user = await createGate(policy, { ...options, principal: { kind: 'user', id: principal.user } }).filter(
            'document',
            rows,
            { views: ['envelope'] }
        );
        const seen = new Set(user.visible.map(row => row.id));
        if (agent.visible.some(row => !seen.has(row.id))) {
            throw new Error(`${principal.agent} saw more than ${principal.user}`);
        }
    })
);
```

Run the same properties against a mutated policy now and then (a rule removed, a comparison flipped). A mutation no test notices points at a case the seeded rows don't cover.
