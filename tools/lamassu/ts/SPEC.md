# lamassu specification

Version 0.1

This document defines what every implementation of lamassu does, so one written from it alone (in any language) makes
the same decisions, calls loaders in the same order and writes the same verdicts as every other. The
[test vectors](./test-vectors/) check it. Where an implementation's API differs by language (names, async style, error
types), only what is observable is specified: decisions, verdicts, outputs, loader calls, audit entries and error kinds.

Versions are `major.minor`. Implementations that share a major version agree on everything here; a minor version adds
without changing an existing decision. Policy documents name the version they are written for.

## 1. Model

A **policy** says who may see which parts of which rows.

- A **resource** is a kind of row (a document, a folder). Each has typed **columns**, a **key** (one or more columns
  that identify a row), and **immutable** columns (that never change once the row exists; the datastore enforces it).
  Key columns always count as immutable.
- A **view** is a named set of a resource's columns (always including the key): the unit of permission. A caller asks
  for views, and gets a row's columns only through the views it was allowed.
- A **subject** is the user whose rights apply: a string or an integer, per policy.
- A **fact** is a value rules may read that isn't a column. A **viewer fact** depends only on the request (the
  workspaces the subject belongs to, whether the subject's org is suspended). A **row fact** is keyed by some of a
  row's columns (a share on the document, the ancestors of the document's org). Facts are loaded by the application's
  **loaders**, in batches. A self-referential hierarchy (org ancestors, folder parents) is a fact, never a delegation.
- A **rule** is a named condition. Each view has **allow** rules and **deny** rules. Each resource also has **near**
  rules, which replace every view's allow rules for a service acting about a subject.
- A **delegation** `visible(view, via)` is a condition that holds when the principal may see `view` of the row whose
  key is the values of the `via` columns (an attachment is visible when its document's body is).
- A **code rule** is a condition written in the host language: opaque to every tool that reads the policy, never
  copy-safe, and audited each time it runs. It is an escape hatch, not part of the language.

Rules are pure and synchronous: a condition is a function of the row's columns, the facts it reads, `now` and the
subject. They never read a clock or do I/O.

## 2. Policy documents

A policy is plain data (JSON, or anything that parses to the same values). The TypeScript builder writes one, and an
imported spec file is one; both are checked and evaluated the same way. Its JSON Schema is published as
`lamassu/policy.schema.json`. Ordered things are arrays, because order matters (tiers, the load log, rule order in
verdicts) and some languages' maps have none.

```text
Policy      = { "lamassu": "0.1", "subject": "string" | "integer",
                "facts": [ { "name": Name, "type": FactType } ... ],
                "resources": { Name: Resource ... } }
Resource    = { "key": [Name ...1+], "columns": { Name: ValueType ... }, "immutable": [Name ...],
                "facts": [ { "name": Name, "key": [Name ...1+], "type": FactType } ... ],
                "code": [ { "name": Name, "columns": [Name ...], "facts": [Name ...], "scope"?: Condition } ... ],
                "views": { Name: { "columns": [Name ...1+], "allow": [Rule ...], "deny": [Rule ...] } ... },
                "near": [Rule ...] }
Rule        = { "name": Name, "condition": Condition, "reason"?: non-empty string }
ValueType   = "string" | "integer" | "boolean" | "timestamp" | "set<string>" | "set<integer>", each optionally
              suffixed "?" (nullable)
FactType    = ValueType | { "fields": { Name: ValueType ... }, "nullable": boolean }      (a record)
Condition   = { "and": [Condition ...1+] } | { "or": [Condition ...1+] } | { "not": Condition }
            | { "const": boolean }
            | { Cmp: [Operand, Operand] }      Cmp = "eq" | "ne" | "lt" | "le" | "gt" | "ge" | "in" | "intersects"
            | { "isNull": Operand }
            | { "visible": { "view": "resource.view", "via": [Name ...1+] } }
            | { "code": Name }
Operand     = { "column": Name } | { "fact": Name } | { "fact": Name, "field": Name }
            | { "context": "now" | "subject" }
            | { "literal": string | integer | boolean | [string ...] | [integer ...] }
Name        = ^[A-Za-z][A-Za-z0-9_]*$
```

Every object has exactly the keys shown (`?` marks optional ones); a condition has exactly one key. Lists of names hold
no duplicates. Integer literals are safe integers (|n| ≤ 2^53 − 1). An array literal is a set literal, of one element
type. The column name `views` is reserved.

## 3. Checking a policy

Checking has two stages, each reporting the first error it finds as `(kind, path, message)`: `path` is a JSON pointer
into the document, and messages aren't specified.

1. **Shape** (`kind: shape`): the document matches section 2. Errors are found in document order (keys in the order
   section 2 lists them, arrays in index order).
2. **Meaning** (`kind: meaning`), in this order:
   - Viewer fact names are distinct.
   - For each resource, in document order: `views` isn't a column; key columns exist and are scalar and not nullable;
     immutable columns exist; row facts have distinct names that aren't viewer fact names, keyed by existing scalar
     columns; code rules have distinct names and declare existing columns and facts; each view's columns exist and
     include every key column; rule names are distinct within each list.
   - Code rule implementations: none is given for an undeclared code rule.
   - Then for each resource, in document order:
     - every rule, in order (each view's deny rules then allow rules, views in document order, then near rules), then
       every code rule's scope: each column, fact and code rule it names exists (code rules may not appear in a
       scope), and each delegation names an existing resource and view, via existing columns, as many as the target's
       key, each a scalar of the type of the matching key column;
     - each declared code rule has an implementation;
     - every code rule scope, then every rule in the same order, type-checks (below).
   - The delegation graph is acyclic: view A delegates to view B when a deny or allow rule of A, or a near rule of A's
     resource, contains `visible(B, ...)`. A cycle is reported at the path of the first view in it, in the order the
     graph is walked (resources in document order, views in document order).

**Typing.** A column has its declared type; a fact its declared type; a record's field has the field's type, nullable
if the field or the record is; `now` is `timestamp`; `subject` is the policy's subject type, nullable (an unbounded
service has none); a string literal is `string`, a boolean literal `boolean`, an integer literal a _number literal_, an
array literal a set of its element type (an empty one is a set of any type).

- `eq`, `ne`: both scalars of the same type, ignoring nullability; a number literal matches `integer` and `timestamp`.
- `lt`, `le`, `gt`, `ge`: both `integer` or both `timestamp` (number literals match either). Strings and booleans
  aren't ordered.
- `in`: a scalar in a set of its type.
- `intersects`: two sets of one element type.
- `isNull`: a nullable operand (a nullable value, a nullable record, or the subject).
- A record operand appears only in `isNull`; compare its fields.

## 4. Values

| Type           | Value handed in or loaded                       | Notes                      |
| -------------- | ----------------------------------------------- | -------------------------- |
| `string`       | string                                          | compared by code units     |
| `integer`      | safe integer                                    |                            |
| `timestamp`    | safe integer: milliseconds since the Unix epoch | no date objects, no floats |
| `boolean`      | boolean                                         |                            |
| `set<string>`  | array of strings                                | duplicates are ignored     |
| `set<integer>` | array of safe integers                          |                            |
| record         | object with every declared field                | extra fields are ignored   |

A nullable type also takes null. Every value the gate reads (a column of a row handed in or loaded, a loaded fact) is
checked against its declared type; a value that doesn't match is an error (section 9), never coerced.

**Two-valued null.** A comparison (`eq`, `ne`, `lt`, `le`, `gt`, `ge`, `in`, `intersects`) with a null operand is
false; `isNull` is the only test for null. So `ne(x, "a")` is false when `x` is null, and `not(eq(x, "a"))` is true. A
field of a null record is null.

## 5. Derivations

These are computed from the policy alone, and are part of conformance (`describePolicy` exposes them).

**Tiers.** Each resource has a tier list: the facts its rules read, each loaded in its own tier.

1. Viewer facts read by any of the resource's rules (deny, allow or near, any view), in the policy's `facts` order.
2. Then row facts read by any of its rules, in the resource's `facts` order.
3. Then delegations its rules contain, one entry per distinct `(view, via)`, named
   `visible(<resource>.<view>, via <col>, <col>)` (via columns joined by `", "`), sorted by name in code-unit order.

Within each of the three, the entries read only by allow and near rules come first, then those read by any deny rule
(of any view), each group keeping the order above. Deny rules rarely hold, so a row that no rule in play can allow is
decided `no-allow` (section 7.4) before anything only a deny rule needs is loaded for it.

A fact is read by a rule if the rule names it in an operand or uses a code rule that declares it. Tier `i` (from 1)
loads entry `i`; tier 0 has nothing loaded. A **self-delegation** is one to a view of the same resource via exactly
the key columns, in key order: it is decided from the row at hand and loads nothing.

**A rule's tier** is the highest tier among the facts it reads, or 0. **A rule's columns** are the columns it reads
directly (operands and code rule columns), plus the key columns of each row fact it reads and the via columns of each
delegation.

**Copy-safe rules.** A rule is copy-safe, meaning a stale copy of the row gives the same answer as the row, when it
runs no code rule, every column it reads directly is immutable, and every fact it reads is a viewer fact, a row fact
keyed only by immutable columns, or a delegation that isn't a self-delegation, via immutable columns. (Facts and
delegated rows are loaded fresh by the gate, so only the copy's own columns can be stale.)

**Required sources.** Every viewer fact, row fact and (for non-self delegations) target resource loader read by some
deny rule must be given to a gate. Listed as viewer facts in policy order, row facts per resource in declaration
order, and loaders sorted by resource name.

## 6. Partial evaluation

A condition is evaluated against the facts available so far. Its value is true, false, or **unknown**, carrying the
set of tiers it waits on:

- An operand reading a fact whose tier is not yet available is unknown, waiting on that tier. A comparison or `isNull`
  with an unknown operand is unknown, waiting on the union of its operands' tiers. Otherwise it follows section 4.
- `visible` is unknown, waiting on its tier, until its tier is available; then it is whether the delegated row and view
  were allowed (false when a via value is null or the row doesn't exist).
- A code rule is unknown, waiting on its declared facts' tiers, until all have loaded; then its implementation runs with
  the declared columns (as handed in), the declared facts (as loaded), and `{now, subject}`. It must return a boolean.
- `and`: false if any part is false; else true if every part is true; else unknown, waiting on the union of the unknown
  parts. `or` dually. `not` negates a boolean and keeps an unknown. `const` is its value. Parts are evaluated in order;
  a decisive part stops the evaluation of the rest.

A fact of tier `k` is available to an evaluation at tier `t` only if `k ≤ t`, it has a source, and it has been loaded
for that row. Because of this, a rule's value at a tier depends only on the row and the facts, never on which other
rows or calls caused a load.

## 7. The gate

A gate is created per request with:

- `principal` (section 7.1);
- `now`: a safe integer, milliseconds since the epoch, fixed for the gate;
- `sources`: viewer fact loaders by name, and per resource an optional row `load` and row fact loaders by name;
- `audit`: a sink receiving audit entries (section 7.6).

Creation fails (`usage`) when an input isn't valid or a required source (section 5) is missing; a gate that couldn't
deny never starts. It then audits an unbounded-service principal.

### 7.1 Principals

| Kind                | Fields                    | Subject | Rules in play per view      |
| ------------------- | ------------------------- | ------- | --------------------------- |
| `user`              | `id`                      | `id`    | the view's allow rules      |
| `delegated`         | `user`, `agent`, `scope`  | `user`  | the view's allow rules      |
| `service`           | `name`, `about`, `scope`  | `about` | the resource's near rules   |
| `unbounded-service` | `name`, `reason`, `scope` | null    | none: allowed unless denied |

Deny rules always apply. `scope` is a list of view ids (`resource.view`); a view outside it is denied before any rule
runs, at every delegation hop too, so a delegated principal never exceeds the intersection of its scope and the user's
rights. The subject has the policy's subject type; names and reasons are non-empty strings.

### 7.2 Loaders

All loaders receive a context `{subject, now}`.

- A viewer fact loader returns the fact's value.
- A row fact loader receives a list of distinct keys (objects of the fact's key columns) and returns a list of values,
  one per key, in order. A row `load` receives keys of the resource's key columns and returns, per key, the row or
  null when it doesn't exist.
- Null is an answer. Not returning a list, returning fewer answers (or an absent value for a key), more answers, a
  value of the wrong type, or a row whose key differs from the one asked is an error (`loader`): the gate fails closed.

### 7.3 Calls

`filter`, `require` and `read` take the views asked for as `{views, optional?}`: `views` lists one or more **required**
views (a row is returned only when all are allowed), and `optional` lists views each reported as granted or not.
`explain` and `fromCopies` take a list of one or more views. Naming no required view, an unknown view, or a view twice
is a `usage` error. Rows handed
in must have, valid for their types, the key, the columns of the requested views, and the columns of every rule that
may run (section 5, including those of views reached by self-delegation); otherwise it's a `row` error.

- `filter(resource, rows, {views, optional?})` returns the visible rows, in order, and how many were dropped.
- `require(resource, rows, {views, optional?})` returns every row, or fails (`denied`) carrying the verdict of every denied required
  (row, view), in row order then view order.
- `read(resource, key, {views, optional?})` loads the row by key (memoized) and gates it; a row that doesn't exist and a row that is
  denied are both `{found: false}`, so existence never leaks. The key must name exactly the key columns.
- `explain(resource, rows, views)` returns a verdict for every (row, view) in order (section 8).
- `fromCopies(resource, copies, views)` decides from copies (section 10).
- `unsafeBypass(resource, rows, {reason})` returns the rows unchecked and audits a bypass. The reason is required.

A returned row has the key columns and every required view's columns as fields, and `views`, mapping each optional view
to `{granted: true, value: <the key and that view's columns>}` or `{granted: false}`.

### 7.4 Deciding a row and view

Each call decides every (row, view) asked for, as **units**, for one resource at a time. Each unit holds a state per
deny rule and per rule in play: value (initially unknown) and outcome (`allow`, `deny`, `no`, `skipped`, or none).

A unit outside the principal's scope is decided at once: `deny`, decidedBy `outside-scope`, tier 0, every rule
`outside-scope`. A unit whose verdict is memoized (section 7.5, normal mode only) takes it. Every other unit is
**active**. Then, for `t = 0, 1, …, number of tiers`, stopping early once no active unit has a relevant rule:

1. If `t ≥ 1`: the rows that need tier `t` are those of active units with a relevant rule still waiting on `t`. If any,
   and tier `t` has a source, load it for them (section 7.5).
2. Step every active unit, in order.

A rule is **relevant** to an undecided unit while it has no outcome and is a deny rule, or a rule in play before one
has held (in explain mode: every rule without an outcome, decided or not). A **step**:

1. Re-evaluate each deny rule without an outcome (if the unit is undecided, or in explain mode): at tier 0 always,
   later only if it waits on `t`. True gives outcome `deny`, false `no`.
2. If undecided and a deny rule has outcome `deny`, decide `deny`, decidedBy the first such rule in declaration order,
   at tier `t`.
3. If undecided, no rule in play has held yet, and the principal isn't an unbounded service: re-evaluate each rule in
   play without an outcome, in declaration order (in explain mode, every rule in play without an outcome, always). True
   gives `allow`, false `no`; unknown, for an allow or near rule, gives `skipped` if every tier it waits on has no
   source (listing those facts in tier order). The first rule found to hold in this pass, in declaration order, is the
   one that **held**.
4. If still undecided:
   - if a rule held, or the principal is an unbounded service, and no deny rule is without an outcome: `allow`,
     decidedBy that rule (`allow`, or `near` for a service), or `unbounded-service`;
   - otherwise, if no rule held and no rule in play is without an outcome: `deny`, decidedBy `no-allow` (even with deny
     rules still pending: nothing could allow it).

Every unit is decided by the last tier, because deny facts always have sources and allow rules waiting only on missing
sources are skipped. Normal mode stops evaluating a unit once decided (its other rules stay `not-evaluated`).

**Delegations.** Loading tier `t` for a delegation `visible(B, via)` from a resource other than B's (or via other
columns than the key): take the via values of the needing rows; skip rows with a null via value (not visible) and keys
already known for B; load the remaining distinct keys through B's resource `load`, in the order first needed (rows
memoized from earlier loads aren't loaded again); decide view B for the rows found, as one nested evaluation of B's
resource in normal mode, with the same principal; record each key's result (missing rows: not visible). A
self-delegation instead decides view B for the needing rows themselves, as a nested evaluation of the same resource.
Nested evaluations load what they need as they go, inside the outer tier.

### 7.5 Load order and memo

Loads happen exactly when section 7.4 says, so the sequence of loader calls (the **load log**) is part of
conformance. Each load asks only for what isn't memoized: a viewer fact once per gate; a row fact for the distinct
keys (of the fact's key columns) of the needing rows, in the order of those rows, skipping keys already loaded;
rows by key likewise. A load with nothing left to ask makes no call.

A gate memoizes, for its lifetime: viewer facts; row facts by (resource, fact, key); rows by (resource, key);
delegation results by (view, key); and, for normal mode, verdicts by (view, the values of every column deciding the
view reads from the row: the key, its rules' columns, and those of views reached by self-delegation). Memoized values never change a decision: results don't depend on what was asked before.

The load log, as the test vectors record it: `{"fact": name}` for a viewer fact, `{"resource": r, "fact": f, "keys":
[...]}` for a row fact batch, `{"resource": r, "keys": [...]}` for a batch of rows.

### 7.6 Audit

The sink receives:

- `{kind: "unbounded-service", principal, reason, now}` when a gate is created for one;
- `{kind: "bypass", principal, resource, keys, reason, now}` on each `unsafeBypass`;
- `{kind: "code-rule", principal, resource, rule, keys, now}` once per public call that ran a code rule, listing each
  row key it ran for once, in first-run order (also when the call then fails).

## 8. Verdicts and explain mode

```text
Verdict   = { "resource", "key", "view", "decision": "allow" | "deny" | "recheck",
              "decidedBy": { "kind": "allow" | "deny" | "near", "rule": Name }
                         | { "kind": "no-allow" | "outside-scope" | "unbounded-service" | "needs-fresh-row" },
              "tier": integer,
              "rules": [ { "kind": "deny" | "allow" | "near", "rule": Name, "outcome": Outcome,
                           "missingFacts"?: [Name ...] } ...],
              "reasons": [string ...] }
Outcome   = "allow" | "deny" | "no" | "skipped" | "not-evaluated" | "needs-fresh-row" | "outside-scope"
```

`rules` lists the view's deny rules, then the rules in play, each in declaration order; `missingFacts` appears exactly
for `skipped`. `reasons` is the deciding deny rule's reason, or for `no-allow` the reasons of the rules in play that
have one, without duplicates, in order; otherwise empty.

**Explain mode** decides with the same procedure, but every rule in play keeps being evaluated (and its facts loaded)
until it has an outcome, after the unit is decided. Because a rule's value at a tier depends only on the facts of
tiers up to it (section 6), and the deciding rule and tier are fixed by the same steps, explain mode gives the same
decision, decidedBy and tier as normal mode. It neither reads nor writes the verdict memo; delegations inside it are
decided in normal mode.

## 9. Errors

| Kind             | When                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `policy-shape`   | the document doesn't match section 2 (with the JSON pointer)                                                      |
| `policy-meaning` | it doesn't mean something (section 3)                                                                             |
| `usage`          | an invalid gate input or call argument, or a missing required source                                              |
| `row`            | a row the caller handed in lacks a needed column, or has one of the wrong type (a loaded row is a `loader` error) |
| `loader`         | a loader broke its contract (section 7.2)                                                                         |
| `code-rule`      | a code rule returned something other than a boolean                                                               |
| `denied`         | `require` found a denied row, carrying the verdicts                                                               |

## 10. Copies

`fromCopies` decides from copies of rows (a cache, a search index) that may be stale. Units are decided as in section
7.4, but only copy-safe rules are evaluated, and only their columns are read from the copy; every other rule has
outcome `needs-fresh-row`. A unit is `recheck`, decidedBy `needs-fresh-row`, when:

- a rule in play held and every copy-safe deny rule is false, but a deny rule isn't copy-safe; or
- no copy-safe rule in play can hold, a rule in play isn't copy-safe, and every copy-safe deny rule is false.

A copy-safe deny rule holding denies as usual. A row is `denied` if any of its views is denied, `allowed` (output as in
section 7.3, every view required) if all are allowed, and otherwise `recheck`, for the caller to read it by key.

## 11. Test vectors

`test-vectors/data/test-vectors.json` holds:

```text
{ "specVersion": "0.1",
  "policies": { Id: Policy ... },
  "invalidPolicies": [ { "name", "policy": any, "error": { "kind": "shape" | "meaning", "path": string } } ... ],
  "descriptions": [ { "policy": Id, "description": Description } ... ],
  "cases": [ { "name", "policy": Id, "world": World, "principal": Principal, "now": integer,
               "createError"?: ErrorKind,
               "calls": [ Call ... ], "log": [LoadLogEntry ...], "audit": [AuditEntry ...] } ... ] }
World    = { "facts"?: { Name: value }, "resources"?: { Name: { "rows"?: [row ...],
             "facts"?: { Name: [ { "key": object, "value": any } ... ] } } } }
Call     = { "call": "filter" | "require" | "read" | "explain" | "fromCopies", "resource": Name,
             "rows"?: [row ...], "key"?: object, "views": [Name ...], "optional"?: [Name ...],
             "result"?: any, "error"?: ErrorKind }
```

A call's `views` and `optional` are its arguments of section 7.3, held flat: `filter`, `require` and `read` are called
with `{views, optional}` (leaving `optional` out when the call has none), `explain` and `fromCopies` with the list
`views`.

A case runs every call, in order, on one gate created from the case, with sources built from the world: a viewer fact
or row fact is given a loader only if the world has it; a row fact loader answers each key with the world's value
(leaving a key out of the world leaves it unanswered); every resource in the world gets a `load`. `log` and `audit`
cover the whole case. A case with `createError` expects creating the gate to fail with that kind, and has no calls. Each call has a `result` (the call's output as JSON) or an `error` (section 9's kind). `require`
results that fail are `{ "error": "denied", "verdicts": [...] }`. Descriptions are `describePolicy` output. Code rules
are host-language functions, so the vectors have none.

## Changelog

### 0.1

First version: the policy language, checking, derivations, partial evaluation, the gate with tiered loading and its
load log, principals, verdicts and explain mode, copies, and audit.
