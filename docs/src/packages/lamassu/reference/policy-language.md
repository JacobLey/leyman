---
description: Every part of a lamassu policy, in the typed builder and as a plain JSON document. Value and fact types, relations, rules and operands, three-valued logic, delegation, code rules, writes, and what describePolicy reports.
---

# Policy language

A policy is plain data. `defineSchema` and `buildPolicy` write one with types checked as you type, and `definePolicy` checks one read from a file. Both make the same document, which `policy.document` holds, frozen. The [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md) (sections 2, 3 and 14) is the authority on everything below; this page lists it by part. For how to put a policy together, see [Writing policies](/packages/lamassu/guides/policies).

## The document

```text
Policy   = { "lamassu": "0.3", "subject": "string" | "integer",
             "facts": [ { "name", "type" } ... ],
             "resources": { Name: Resource ... } }
Resource = { "key": [Name ...1+], "columns": { Name: ValueType ... }, "immutable": [Name ...],
             "facts": [ { "name", "key": [Name ...1+], "type", "relation"?: "key" | "keyAndSubject" } ... ],
             "code": [ { "name", "columns": [Name ...], "facts": [Name ...] } ... ],
             "views": { Name: { "columns": [Name ...1+], "allow": [Rule ...], "deny": [Rule ...],
                                "boundary": [Rule ...] } ... },
             "writes"?: Writes }
Rule     = { "name", "condition": Condition, "reason"?: non-blank string }
```

| Part                  | Builder                                                                                        | Document                                                                                           | Notes                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Specification version | set by the package                                                                             | `"lamassu": "0.3"`                                                                                 | A document names the exact version it is written for, and this package reads only `0.3` (`SPEC_VERSION`). |
| Subject type          | `subject: 'string'`                                                                            | `"subject": "string"`                                                                              | `'string'` or `'integer'`: the type of a user's id.                                                       |
| Viewer facts          | `facts: { memberWorkspaces: 'set<string>' }`                                                   | `"facts": [{ "name": ..., "type": ... }]`                                                          | Facts about the request, loaded once per gate.                                                            |
| Key                   | `key: 'id'` or `key: ['orgId', 'id']`                                                          | `"key": ["id"]`                                                                                    | One or more columns, scalar and never null. Key columns count as immutable.                               |
| Columns               | `columns: { id: 'string', ... }`                                                               | `"columns": { "id": "string" }`                                                                    | The name `views` is reserved.                                                                             |
| Immutable columns     | `immutable: ['workspaceId']`                                                                   | `"immutable": [...]`                                                                               | Columns the datastore never changes once the row exists. Rules on them are safe on stale copies.          |
| Foreign keys          | `foreignKeys: ['folderId']`                                                                    | the keys of `writes.references`                                                                    | Builder only: each needs reference rules in `writes`, which the types enforce.                            |
| Row facts             | `facts: { legalHold: { key: 'id', type: 'boolean', relation?: 'key' } }`                       | `"facts": [{ "name", "key", "type", "relation"? }]`                                                | Keyed by some of the row's columns, never a set column, loaded in batches.                                |
| Views                 | `views: { envelope: ['id', 'title'] }`                                                         | `"views": { "envelope": { "columns": [...] ... } }`                                                | Each lists its columns and must include every key column.                                                 |
| Rules                 | `buildPolicy(schema, { document: $ => ({ views: { envelope: { allow, deny, boundary } } }) })` | each view's `allow`, `deny` and `boundary`                                                         | Rule names are distinct within each list.                                                                 |
| Code rules            | `$.unsafeCode(name, { columns, facts }, fn)`                                                   | `"code": [{ "name", "columns", "facts" }]`, and the function in `definePolicy(document, { code })` | See [Code rules](#code-rules).                                                                            |
| Writes                | `writes: { ... }` beside `views`                                                               | `"writes": { ... }`                                                                                | See [Writes](#writes).                                                                                    |

Names match `^[A-Za-z][A-Za-z0-9_]*$`, and a view id is `resource.view`. The order of an object's keys means nothing: wherever the specification walks an object, it goes by name in code-unit order. Every string is well-formed Unicode, so a lone surrogate (`"\ud800"`) in a policy is a `shape` error.

## Value types

| Type           | Value handed in or loaded                    | Also taken by this package                                   | Compared                        |
| -------------- | -------------------------------------------- | ------------------------------------------------------------ | ------------------------------- |
| `string`       | a well-formed string                         |                                                              | by UTF-16 code unit             |
| `integer`      | a safe integer                               | a `bigint` in the safe range                                 | by value                        |
| `timestamp`    | a safe integer, milliseconds since the epoch | a `bigint` in the safe range, a valid `Date` (floored to ms) | by value                        |
| `boolean`      | `true` or `false`                            |                                                              | `false` before `true` in a page |
| `set<string>`  | an array of strings                          |                                                              | duplicates are ignored          |
| `set<integer>` | an array of safe integers                    | `bigint` elements in the safe range                          | duplicates are ignored          |

A `?` suffix makes a type nullable (`string?`). A value that doesn't match its declared type is an error, never coerced: a `LamassuRowError` in a row you hand in, a `LamassuLoaderError` in what a loader returns. A time finer than milliseconds is read as the floor of its milliseconds, which is how `pg` parses a `timestamptz` into a `Date` already.

## Fact types and relations

A fact's type is a value type, or a record: `{ fields: { views: 'set<string>', expiresAt: 'timestamp?' }, nullable: true }`. A record appears in a condition only inside `isNull`; compare its fields with `$.field(fact, field)`. A field of a null record is null.

A row fact may declare the `relation` it is read from, which lets a [scope](/packages/lamassu/guides/scopes) read it in SQL:

| `relation`      | Matched on                      | Allowed types                                           | Value                                                                                     |
| --------------- | ------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `key`           | the fact's key columns          | a set that isn't nullable, a nullable record, `boolean` | the elements of the matching rows, the one matching row (or null), or whether one matches |
| `keyAndSubject` | the key columns and the subject | the same                                                | the same, among rows for the subject                                                      |

Any other type with a relation is refused (a compile error in the builder, a `meaning` error in a document). A key with a null column matches no row, and neither does any key of a `keyAndSubject` fact when there is no subject (an unbounded service): the fact then has its absent value (an empty set, null, false) and the gate doesn't call the loader. Your loader must answer what its relation holds; [`checkRelation`](/packages/lamassu/guides/testing) checks that. A table behind a record or boolean fact holds at most one row per key (and subject), so give it a unique constraint. There is no third relation mode: a share to a group is a database view keyed by key and subject (see [Group shares](/packages/lamassu/guides/group-shares)).

## Operands

| Builder                                               | Document                                    | Type                                                                                 |
| ----------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| `$.col('workspaceId')`                                | `{ "column": "workspaceId" }`               | the column's type                                                                    |
| `$.after('title')`                                    | `{ "after": "title" }`                      | the column's type, as an update leaves it; only in the write rules that see a change |
| `$.fact('memberWorkspaces')`                          | `{ "fact": "memberWorkspaces" }`            | the fact's type (a viewer fact, or a row fact of this resource)                      |
| `$.field('share', 'expiresAt')`                       | `{ "fact": "share", "field": "expiresAt" }` | the field's type, nullable when the field or the record is                           |
| `$.now()`                                             | `{ "context": "now" }`                      | `timestamp`: the gate's `now`                                                        |
| `$.subject()`                                         | `{ "context": "subject" }`                  | the policy's subject type, nullable (an unbounded service has none)                  |
| a bare value: `'envelope'`, `3`, `true`, `['a', 'b']` | `{ "literal": ... }`                        | `string`, a number literal (matches `integer` and `timestamp`), `boolean`, a set     |

An array literal holds one element type; an empty one is a set of any type. A number literal must be a safe integer (`1.0` and `1e3` count, `1.5` doesn't).

## Conditions

| Builder                                      | Document                                                            | Type-checks when                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `$.eq(a, b)`, `$.ne(a, b)`                   | `{ "eq": [a, b] }`, `{ "ne": [a, b] }`                              | both are scalars of one type, ignoring nullability                               |
| `$.lt`, `$.le`, `$.gt`, `$.ge`               | `{ "lt": [a, b] }` ...                                              | both are `integer`, or both `timestamp`; strings and booleans aren't ordered     |
| `$.in(value, set)`                           | `{ "in": [value, set] }`                                            | a scalar in a set of its type; a timestamp is never `in` anything                |
| `$.intersects(a, b)`                         | `{ "intersects": [a, b] }`                                          | two sets of one element type                                                     |
| `$.isNull(value)`                            | `{ "isNull": value }`                                               | the value is nullable (a nullable column, fact, field or record, or the subject) |
| `$.is(value)`                                | `{ "eq": [value, { "literal": true }] }`                            | a `boolean` or `boolean?`                                                        |
| `$.and(...)`, `$.or(...)`                    | `{ "and": [...] }`, `{ "or": [...] }`                               | one or more conditions                                                           |
| `$.not(c)`                                   | `{ "not": c }`                                                      |                                                                                  |
| `$.constant(true)`                           | `{ "const": true }`                                                 |                                                                                  |
| `$.visible('folder.envelope', ['folderId'])` | `{ "visible": { "view": "folder.envelope", "via": ["folderId"] } }` | the via columns match the target's key columns, in number and type               |
| `$.unsafeCode(name, { columns, facts }, fn)` | `{ "code": "name" }`                                                | the resource declares the code rule                                              |
| `$.rule(name, condition, { reason })`        | `{ "name", "condition", "reason"? }`                                | `reason` is non-blank: a code safe to show the user                              |

Rules are pure and synchronous: a condition reads the row's columns, the facts it names, `now` and the subject, and nothing else.

## Three-valued logic

Conditions follow SQL's three-valued logic, so they compile to a `WHERE` clause unchanged.

| Condition                                         | Value                                                                          |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| a comparison with a null operand                  | unknown, so `ne(x, 'a')` and `not(eq(x, 'a'))` are both unknown for a null `x` |
| `in` or `intersects` with a null element or set   | unknown                                                                        |
| `isNull`                                          | true or false, never unknown because of a null                                 |
| `and`                                             | false if any part is false, else unknown if any part is, else true             |
| `or`                                              | true if any part is true, else unknown if any part is, else false              |
| `not`                                             | swaps true and false, keeps unknown                                            |
| a fact with no source                             | unknown, with the cause `missing-source`                                       |
| `visible` to a view outside the principal's scope | unknown, with the cause `outside-scope`                                        |

An unknown resolves against access: an unknown allow or boundary rule doesn't hold, and an unknown deny rule does. So a null, a missing source or a narrower scope can only hide rows. Where null should mean "no", test it first: `$.and($.not($.isNull($.fact('share'))), ...)`.

## Delegation

`visible(view, via)` holds when the principal may see `view` of the row whose key is the values of the `via` columns (a document is visible when its folder is). It is:

- false when a via value is null (there is no such row), when the row doesn't exist, or when the view is definitely denied for it;
- unknown when the target view is outside the principal's scope (`outside-scope`), when the gate has no `load` for the target resource (`missing-source`), or when the target was decided on unknowns;
- true when the target view is allowed.

The gate loads the target rows through the target resource's `load`, in one batch per tier, and remembers each standing for the gate's lifetime. A self-delegation (to another view of the same resource via exactly its key columns) is decided on the row at hand and loads nothing. Delegations may not form a cycle between views. A self-referential hierarchy (a folder's parent folder, an org's ancestors) is a row fact your loader computes, such as from a closure table, never a delegation.

## Code rules

`$.unsafeCode(name, { columns, facts }, fn)` is a condition written as a function, for what the language can't say. It declares the columns and facts it reads, gets them typed and frozen, and must return a boolean synchronously. It gets the value a rule would read, whatever a row or loader held: a `Date` as its milliseconds, a `bigint` as its number. Nothing can read inside it, so it is never safe on a stale copy, it widens a scope wherever it appears, and each call that runs it writes a `code-rule` entry to the audit sink. A declared fact without a source makes it unknown. An error it throws fails the call unchanged; a value other than a boolean is a `LamassuCodeRuleError`. In a document, the resource declares it under `code`, and `definePolicy(document, { code: { document: { name: fn } } })` gives its function.

## Writes

A resource's rules may return `writes` beside `views`. In the document:

```text
Writes  = { "target": Name, "references": { Name: RuleSet ... }, "groups": { Name: Group ... },
            "create": { "rules": RuleSet, "after": After }, "update": RuleSet, "delete": RuleSet,
            "ops": { Name: { "groups": [Name ...1+], "after": After } ... },
            "upsert"?: { "scopedBy": Name } }
RuleSet = { "allow": [Rule ...], "deny": [Rule ...] }
Group   = { "columns": [Name ...1+], "rules": RuleSet }
        | { "columns": [Name], "transitions": [ { "from": Scalar, "to": Scalar, "rules": RuleSet } ...1+ ] }
        | { "columns": [Name ...1+], "leave": RuleSet, "enter": RuleSet }
After   = { "keepsVisible": Name } | { "mayLoseVisibility": non-blank string }
```

| Part               | What it says                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `target`           | The view a writer must be allowed on a row to update or delete it. A row it denies is not found.                                                                      |
| `references`       | A rule set per foreign key column, decided on the row as the write leaves it whenever a create sets the column or an update changes it, unless the new value is null. |
| `groups`           | Every column that isn't immutable is in exactly one group. A group's rules run when an update changes any of its columns.                                             |
| a group's `rules`  | Plain rules, which may read the new values with `$.after(column)`.                                                                                                    |
| `transitions`      | A table of allowed changes of one string, integer or boolean column that isn't nullable. A change it doesn't list is denied, decided by `no-transition`.              |
| `leave`, `enter`   | A move: `leave` rules read the row as it is, `enter` rules the row as the update leaves it.                                                                           |
| `create`           | The rules every create needs, decided on the new row, and what holds after.                                                                                           |
| `update`, `delete` | The rules every update or delete needs. `update` may read `$.after`.                                                                                                  |
| `ops`              | The named updates a caller asks for, each changing only its groups, and what holds after. An op may not be named `create`, `delete`, `upsert` or like a view.         |
| `after`            | `{ keepsVisible: view }`: the writer must still be allowed that view of the row it leaves. `{ mayLoseVisibility: reason }`: the write may hand the row away.          |
| `upsert.scopedBy`  | Allows upserts. A key column with reference rules, decided first, so a writer who may not write under that key learns nothing about whether the row exists.           |

A rule set allows when an allow rule holds and no deny rule does, like a view without boundary rules. An empty rule set allows nothing. Op ids, `document.create`, `document.delete` and `document.<op>`, go in a principal's scope beside view ids.

### Checks

`authorize` decides each of these for a row, in this order, and a `forbidden` result names each one that denied:

| Check                        | Decided on                                                       | When                                                                          |
| ---------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `target`                     | the target view, on the row as it is                             | update and delete; a row it denies is `not-found` instead                     |
| `create`, `update`, `delete` | the op's rule set                                                | always                                                                        |
| `group:<g>`                  | a plain group's rules, on the change                             | an update that changes one of its columns                                     |
| `transition:<g>`             | the transition from the value as it is to the new one            | the same                                                                      |
| `leave:<g>`, `enter:<g>`     | a move's rules, on the row as it is, then as it is left          | the same                                                                      |
| `reference:<c>`              | the column's reference rules, on the row as it is left           | a create sets the column, or an update changes it, to a value that isn't null |
| `after:<v>`                  | the `keepsVisible` view, on the row as it is left                | create and update                                                             |
| `view:<v>`                   | each view the request asks to get back, on the row as it is left | when asked for                                                                |

A column changes when its new value differs from its value as it is (sets by their elements). See [Writes and appliers](/packages/lamassu/guides/writes).

## A builder example

```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', suspended: 'boolean' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            facts: {
                share: {
                    key: 'id',
                    type: { fields: { expiresAt: 'timestamp?' }, nullable: true },
                    relation: 'keyAndSubject',
                },
            },
            views: { envelope: ['id', 'title'] },
        },
    },
});

const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                    $.rule(
                        'shared',
                        $.and(
                            $.not($.isNull($.fact('share'))),
                            $.or(
                                $.isNull($.field('share', 'expiresAt')),
                                $.gt($.field('share', 'expiresAt'), $.now())
                            )
                        )
                    ),
                ],
                deny: [$.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' })],
            },
        },
    }),
});

// The same policy as plain data, ready to write to a file
const document = JSON.stringify(policy.document);
```

## Importing a document

`definePolicy(document, { code })` checks a parsed document, first its shape against the JSON Schema published at `lamassu/policy.schema.json`, then its meaning (names exist, types match, no delegation cycle), and throws a [`LamassuPolicyError`](/packages/lamassu/reference/errors#lamassupolicyerror) at the first problem, with a JSON pointer. A policy defined this way is typed loosely (any resource, view or column) and checked the same way at run time. It takes the value already parsed, so it can't see a key written twice in one object, which `JSON.parse` keeps silently: check text from a source you don't trust for duplicate keys before parsing it.

## `describePolicy(policy)`

Returns what the analyzer derived, as plain data that every implementation writes alike:

| Field                                             | What                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `required.viewerFacts`                            | viewer facts a deny rule reads, which every gate must be given                                                                                                                                                                              |
| `required.rowFacts`                               | the same per resource, for row facts                                                                                                                                                                                                        |
| `required.loaders`                                | resources whose `load` a deny rule needs, through a delegation                                                                                                                                                                              |
| `delegations`, `delegationDepth`                  | every `{ from, to }` edge between views, and the longest chain                                                                                                                                                                              |
| `resources[r].tiers`                              | the load order: viewer facts, row facts, then delegations, each kind with what only allow rules read first; each with `tier`, `kind`, `name` and `readByDeny` (a row fact also `key` and `relation`, a delegation `view`, `via` and `self`) |
| `resources[r].views[v].columns`                   | the view's columns                                                                                                                                                                                                                          |
| `resources[r].views[v].allow`, `deny`, `boundary` | each rule's `name`, `tier`, `columns`, `copySafe`, `code` and `scope` (`{ exact, widened }`)                                                                                                                                                |
| `resources[r].views[v].scope`                     | `{ user, service, unboundedService }`: whether the view's scope is exact for each kind of principal, and where it is widened                                                                                                                |
| `resources[r].writes.tiers`                       | the tiers only write rules add                                                                                                                                                                                                              |
| `resources[r].writes.ops[o]`                      | each op's `columns`, the `views` its decision may read, and its `mayLoseVisibility` reason when it has one                                                                                                                                  |

A rule is copy-safe when it runs no code rule, reads only immutable columns directly, and reads only viewer facts, row facts keyed by immutable columns, and delegations (other than self-delegations) via immutable columns. [`countExact`](/packages/lamassu/reference/gate#gate-countexact-resource-views-count) requires every view's scope to be exact for the principal's kind, as this reports it.
