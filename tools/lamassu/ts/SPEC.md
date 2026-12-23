# lamassu specification

Version 0.3

This document defines what every implementation of lamassu does, so one written from it alone (in any language) makes
the same decisions, calls loaders in the same order and writes the same verdicts as every other. The
[test vectors](https://github.com/JacobLey/leyman/tree/main/tools/lamassu/test-vectors) check it. Where an
implementation's API differs by language (names, async style, error types), only what is observable is specified:
decisions, verdicts, outputs, loader calls, audit entries and error kinds.

Versions are `major.minor`. From 1.0, implementations that share a major version agree on everything here, and a minor
version adds without changing an existing decision. Before 1.0, a minor version may change anything, so a policy
document names the exact version it is written for, and an implementation reads only its own.

## 1. Model

A **policy** says who may see which parts of which rows, and who may write them (section 14).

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
- A row fact may declare the **relation** it is read from: a table (or view) of rows matched to the resource's rows on
  the fact's key columns, and with `keyAndSubject` on the subject too. A **relational** fact is a set (the elements of
  the matching rows), a nullable record (the one matching row, or null) or a boolean (whether a row matches). A key
  with a null column matches no row, and neither does any key of a `keyAndSubject` fact when there is no subject: the
  fact then has its **absent value** (an empty set, null, false), and the gate doesn't ask the loader (section 7.5).
  A relation is what lets the gate's decision be written as a query (section 12).
- A **rule** is a named condition. Each view has **allow** rules, **deny** rules and **boundary** rules; boundary rules
  replace the view's allow rules for a service acting about a subject, so a view without boundary rules allows such a
  service nothing.
- A **delegation** `visible(view, via)` is a condition that holds when the principal may see `view` of the row whose
  key is the values of the `via` columns (an attachment is visible when its document's body is). It is false only when
  that view is definitely denied, and unknown when it can't be told (section 6).
- A **code rule** is a condition written in the host language: opaque to every tool that reads the policy, never
  copy-safe, and audited by every call that runs it. It is an escape hatch, not part of the language.

Rules are pure and synchronous: a condition is a function of the row's columns, the facts it reads, `now` and the
subject. They never read a clock or do I/O.

## 2. Policy documents

A policy is plain data (JSON, or anything that parses to the same values). The TypeScript and Go builders write one,
and an imported spec file is one; all are checked and evaluated the same way. Its JSON Schema is published as
`lamassu/policy.schema.json`. Ordered things are arrays, because order matters (tiers, the load log, rule order in
verdicts) and some languages' maps have none. The order of an object's keys (`resources`, `columns`, `views`, a
record's `fields`) means nothing: wherever this specification walks an object, in checking and in every derivation, it
goes by name in **code-unit order** (comparing UTF-16 code units; names are ASCII, so this is byte order).

```text
Policy      = { "lamassu": "0.3", "subject": "string" | "integer",
                "facts": [ { "name": Name, "type": FactType } ... ],
                "resources": { Name: Resource ... } }
Resource    = { "key": [Name ...1+], "columns": { Name: ValueType ... }, "immutable": [Name ...],
                "facts": [ { "name": Name, "key": [Name ...1+], "type": FactType,
                             "relation"?: "key" | "keyAndSubject" } ... ],
                "code": [ { "name": Name, "columns": [Name ...], "facts": [Name ...] } ... ],
                "views": { Name: { "columns": [Name ...1+], "allow": [Rule ...], "deny": [Rule ...],
                                   "boundary": [Rule ...] } ... },
                "writes"?: Writes }                                                      (section 14)
Rule        = { "name": Name, "condition": Condition, "reason"?: non-blank string }
ValueType   = "string" | "integer" | "boolean" | "timestamp" | "set<string>" | "set<integer>", each optionally
              suffixed "?" (nullable)
FactType    = ValueType | { "fields": { Name: ValueType ... }, "nullable": boolean }      (a record)
Condition   = { "and": [Condition ...1+] } | { "or": [Condition ...1+] } | { "not": Condition }
            | { "const": boolean }
            | { Cmp: [Operand, Operand] }      Cmp = "eq" | "ne" | "lt" | "le" | "gt" | "ge" | "in" | "intersects"
            | { "isNull": Operand }
            | { "visible": { "view": ViewId, "via": [Name ...1+] } }
            | { "code": Name }
Operand     = { "column": Name } | { "after": Name } | { "fact": Name } | { "fact": Name, "field": Name }
            | { "context": "now" | "subject" }
            | { "literal": string | integer | boolean | [string ...] | [integer ...] }
Name        = ^[A-Za-z][A-Za-z0-9_]*$
ViewId      = ^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$       (a resource's name, ".", one of its views' names)
```

Every object has exactly the keys shown (`?` marks optional ones); a condition has exactly one key. Lists of names hold
no duplicates. An array literal is a set literal, of one element type. The column name `views` is reserved.

**Numbers.** A JSON number is read as the nearest IEEE 754 double, as JSON parsers in most languages read it. It is an
integer when that double is whole and safe (|n| ≤ 2^53 − 1), however it is written: `1`, `1.0` and `1e3` are integers,
`1.5` and `1e300` aren't. A number literal that isn't an integer is a shape error.

**Duplicate keys.** An object with the same key twice isn't a policy document. An implementation that parses JSON text
itself rejects it as a shape error at that object, found while parsing and so before any other check. One that takes
values already parsed, as the TypeScript `definePolicy` does, never sees the duplicate: JavaScript's `JSON.parse` keeps
the last value without a warning, so text from a source that isn't trusted should be checked for duplicate keys before
it is parsed.

**Strings.** A **non-blank** string holds at least one character that isn't white space. White space is exactly
Unicode's `White_Space` property: U+0009 to U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029,
U+202F, U+205F and U+3000. Trim functions differ from it (JavaScript's `trim` also removes U+FEFF and keeps U+0085, for
one), so implementations test against this list. A rule's `reason` is non-blank, as are a principal's `name`, `agent`
and `reason` (section 7.1) and the reason of an `unsafeBypass` (section 7.3). No other string is checked for blankness:
names and view ids follow their patterns, and a string subject is a value like a column's, so `""` is a subject.

Every string, of a policy or handed to the gate, is **well-formed** Unicode: a sequence of scalar values, so in UTF-16 no
lone surrogate (`"\ud800"` in JSON), and in UTF-8 no invalid byte. A string that isn't has no single reading: a language
whose strings are UTF-8 can't hold it, and a JSON decoder there replaces it with U+FFFD, so two strings the gate holds
apart could compare equal in another implementation. A policy string that isn't well-formed (a literal, a transition's
value, a reason) is a `shape` error at its path; a value that isn't is not of type `string` (section 4), and a string
subject that isn't is `usage`.

## 3. Checking a policy

Checking has two stages, each reporting the first error it finds as `(kind, path, message)`: `path` is a JSON pointer
(RFC 6901) into the document, and messages aren't specified.

1. **Shape** (`kind: shape`): the document matches section 2. Each object is checked before its contents: a missing
   key (in the order section 2 lists them), then a key it may not have (in code-unit order); then its values, in the
   order section 2 lists the keys, and arrays in index order. An object of names (`resources`, `columns`, `views`, a
   record's `fields`) has all its names checked first, in code-unit order, each against `Name` at its member's path
   (`/resources/<name>`), and then its values, in the same order.
2. **Meaning** (`kind: meaning`), in this order:
   - Viewer fact names are distinct.
   - For each resource, in name order:
     1. `views` isn't a column;
     2. each key column, in order, exists, then is a scalar that isn't nullable;
     3. each immutable column, in order, exists;
     4. row fact names are distinct; then each row fact, in order: its name isn't a viewer fact's, then each of its key
        columns, in order, exists, then isn't a set, then, when it declares a relation, its type is relational (a set
        that isn't nullable, a nullable record, or a boolean that isn't nullable);
     5. code rule names are distinct; then each code rule, in order: each of its columns exists, then each of its
        facts is a viewer fact or one of the resource's row facts;
     6. each view, in name order: each of its columns exists, then it includes each key column (in key order), then
        rule names are distinct within its deny rules, then within its allow rules, then within its boundary rules.
   - Code rule implementations, by resource then name, each in name order: none is given for a code rule the resource
     doesn't declare, including for a resource the policy doesn't have.
   - Then for each resource, in name order:
     - every rule, in order (views in name order, each view's deny rules, then allow rules, then boundary rules), its
       condition walked depth first and operands left to right: each column, fact and code rule it names exists, and
       each delegation names an existing resource, then an existing view of it, via existing columns (each in
       order), as many as the target's key, each a scalar of the type of the matching key column (each in order);
     - each declared code rule has an implementation;
     - every rule, in the same order, type-checks (below);
     - its writes, when it has them, mean something (section 14).
   - The delegation graph is acyclic: view A delegates to view B when a deny, allow or boundary rule of A contains
     `visible(B, ...)`. The graph is walked depth first from each view in turn (resources in name order, views in name
     order), following each view's delegation targets in order of first appearance (its deny, then allow, then boundary
     rules, each rule's delegations in tier order); a cycle is reported at the view where the walk first meets it
     again.

**Error paths.** Shape errors point at the value that is wrong: the object for a missing key, one it may not have, or
a duplicate key (section 2), the list for a duplicate name, otherwise the offending value. An array literal that mixes
strings and integers, or holds anything else, is wrong as a whole: the error points at its `/literal`. Meaning errors
point at:

| Check                                                                | Path                                              |
| -------------------------------------------------------------------- | ------------------------------------------------- |
| duplicate viewer fact, row fact, code rule or rule name              | the second declaration's `/name`                  |
| `views` declared as a column                                         | `/resources/<r>/columns/views`                    |
| key, immutable, row fact key, code rule or view column doesn't exist | that entry of the list                            |
| key column a set or nullable; row fact key column a set              | that entry of the list                            |
| row fact named like a viewer fact                                    | the row fact's `/name`                            |
| a relation declared on a type that isn't relational                  | the row fact's `/relation`                        |
| code rule declares a missing fact                                    | that entry of its `facts`                         |
| view lacks a key column                                              | the view's `/columns`                             |
| implementation for an undeclared code rule                           | `/resources/<r>/code`, even with no resource `r`  |
| declared code rule without an implementation                         | `/resources/<r>/code/<i>`                         |
| operand names a missing column or fact                               | the operand's `/column` or `/fact`                |
| field of a fact that isn't a record, or a missing field              | the operand's `/field`                            |
| a record operand outside `isNull`                                    | the operand                                       |
| `code` names a missing code rule                                     | the condition's `/code`                           |
| delegation to a missing resource or view                             | the condition's `/visible/view`                   |
| via column missing, or not the type of its key column                | that entry of `/visible/via`                      |
| via count unlike the target's key                                    | the condition's `/visible/via`                    |
| a comparison, `in` or `intersects` that doesn't type-check           | the condition's operator key (`.../condition/eq`) |
| `isNull` of a value that is never null                               | the condition's `/isNull`                         |
| a delegation cycle                                                   | `/resources/<r>/views/<v>` of the view reported   |

**Typing.** A column has its declared type, and so does an `after` operand (section 14); a fact its declared type; a
record's field has the field's type, nullable if the field or the record is; `now` is `timestamp`; `subject` is the
policy's subject type, nullable (an unbounded service has none); a string literal is `string`, a boolean literal
`boolean`, an integer literal a _number literal_, an array literal of strings `set<string>`, of integers `set<integer>`,
and an empty one a set of any type.

- `eq`, `ne`: both scalars of the same type, ignoring nullability; a number literal matches `integer` and `timestamp`.
- `lt`, `le`, `gt`, `ge`: both `integer` or both `timestamp` (number literals match either). Strings and booleans
  aren't ordered.
- `in`: a scalar in a set of its type. Sets hold strings or integers, never timestamps, so a timestamp is never `in`
  anything.
- `intersects`: two sets of one element type.
- `isNull`: a nullable operand (a nullable value, a nullable record, or the subject). A literal is never null.
- A record operand appears only in `isNull`; compare its fields.

Both operands may be literals (`eq(1, 2)`); the same rules apply, and the comparison is a constant.

## 4. Values

| Type           | Value handed in or loaded                       | Notes                      |
| -------------- | ----------------------------------------------- | -------------------------- |
| `string`       | well-formed string (section 2)                  | compared by code units     |
| `integer`      | safe integer                                    |                            |
| `timestamp`    | safe integer: milliseconds since the Unix epoch | no date objects, no floats |
| `boolean`      | boolean                                         |                            |
| `set<string>`  | array of strings                                | duplicates are ignored     |
| `set<integer>` | array of safe integers                          |                            |
| record         | object with every declared field                | extra fields are ignored   |

A nullable type also takes null. Every value the gate reads (a column of a row handed in or loaded, a loaded fact) is
checked against its declared type; a value that doesn't match is an error (section 9), never coerced. A binding may
also take its language's own encoding of a value, such as a date object for a timestamp or a big integer in the safe
range: it decides on the value of this table, and an encoding that has none (an invalid date, an integer out of range)
is the same error. Such encodings are the binding's own, and outside the test vectors.

**Database times.** A time stored with a finer precision than milliseconds (Postgres's `timestamptz` holds
microseconds) is read as the **floor** of its epoch milliseconds: 1.9 ms after the epoch is 1, and 0.1 ms before it is
−1. A binding reading such a time reads it so, and a translator compares such a column as its floor (section 13), so
the gate and a query agree on every row.

**Three-valued logic.** Conditions have three values: true, false and **unknown**. This is SQL's three-valued logic,
so a rule compiles to a `WHERE` clause unchanged: a `WHERE` drops rows whose condition is unknown, and `NOT unknown` is
unknown.

- A comparison (`eq`, `ne`, `lt`, `le`, `gt`, `ge`) with a null operand is unknown, and so is `in` or `intersects`
  with a null element or set. So `ne(x, "a")` and `not(eq(x, "a"))` are both unknown when `x` is null.
- `isNull` is the only test for null, and is never unknown because of a null.
- `and`, `or` and `not` follow Kleene's logic. `and` is false if any part is false, else unknown if any part is
  unknown, else true; `or` is the dual; `not` swaps true and false and keeps unknown.
- A field of a null record is null.

A value is also unknown when it reads something the gate can't know (section 6): a fact without a source, or a
delegation to a view outside the principal's scope or decided on unknowns. Each unknown carries its **causes**, a set of
`null`, `missing-source` and `outside-scope`: a comparison's are its operands', an `and` or `or`'s those of its unknown
parts, a `not`'s its part's.

**Unknown always resolves against access.** An allow or boundary rule that is unknown doesn't hold; a deny rule that is
unknown holds. So a missing fact, a null where a value was expected, or a narrower scope can only remove rows, never add
them. Write `and(not(isNull(x)), ...)` where null should simply mean false.

## 5. Derivations

These are computed from the policy alone, and are part of conformance (`describePolicy` exposes them).

**Tiers.** Each resource has a tier list: the facts its rules read, each loaded in its own tier.

1. Viewer facts read by any of the resource's rules (deny, allow or boundary, any view), in the policy's `facts` order.
2. Then row facts read by any of its rules, in the resource's `facts` order.
3. Then delegations its rules contain, one entry per distinct `(view, via)`, named
   `visible(<resource>.<view>, via <col>, <col>)` (via columns joined by `", "`), sorted by name in code-unit order.

Within each of the three, the entries read only by allow and boundary rules come first, then those read by any deny rule
(of any view), each group keeping the order above. Deny rules rarely hold, so a row that no rule in play can allow is
decided `no-allow` (section 7.4) before anything only a deny rule needs is loaded for it.

A fact is read by a rule if the rule names it in an operand or uses a code rule that declares it. Tier `i` (from 1)
loads entry `i`; tier 0 has nothing loaded. A **self-delegation** is one to a view of the same resource via exactly
the key columns, in key order: it is decided from the row at hand and loads nothing.

**A rule's tier** is the highest tier among the facts it reads, or 0. **A rule's columns** are the columns it reads
directly (operands, left to right and depth first, and a code rule's declared columns in order), then the key columns
of each row fact and the via columns of each delegation it reads, in tier order; each listed once, where it first
appears.

**Copy-safe rules.** A rule is copy-safe, meaning a stale copy of the row gives the same answer as the row, when it
runs no code rule, every column it reads directly is immutable, and every fact it reads is a viewer fact, a row fact
keyed only by immutable columns, or a delegation that isn't a self-delegation, via immutable columns. (Facts and
delegated rows are loaded fresh by the gate, so only the copy's own columns can be stale.)

**Required sources.** Every viewer fact, row fact and (for non-self delegations) target resource loader read by some
deny rule, of a view or of a write's rule set (section 14), must be given to a gate. Listed as viewer facts in policy
order, row facts per resource (resources in name order) in declaration order, and loaders in name order. What a
delegated view's own allow rules read isn't required: a missing source there makes the delegation unknown, which holds
in a deny rule.

**Delegations** lists every edge of the delegation graph (section 3) as `{from, to}` view ids, grouped by the view
they leave (resources in name order, each resource's views in name order), each view's edges in the order the cycle
check follows them: its targets in order of first appearance in its deny, then allow, then boundary rules, each rule's
delegations in tier order. It is a list of edges by source, not the order a walk meets them. **Delegation depth** is
the longest chain of edges (0 with none).

**Scope exactness** says, per rule and per view, whether a scope (section 12) is exact, judged from the policy alone,
for a principal given every source. A rule's lists the leaves of its own condition (read negated for a deny rule) that
section 12 widens: a code rule (`code`), a delegation under an odd number of `not`s (`negated-visible`), or a comparison
reading row facts, judged in this order: two different row facts (`two-row-facts`), a row fact that declares no relation
(`opaque-fact`), one set fact twice (`two-row-facts`); each `{path, reason}` with the leaf's JSON pointer, in walk order
(depth first, parts in order). Delegations count as exact here. A view's has one entry per kind of principal (`user`,
for users and delegated principals, whose allow rules are in play; `service`, boundary rules; `unboundedService`, none): the
widened leaves of its deny rules and rules in play, in declaration order (deny rules first), each followed by those of
the views it delegates to (not under a `not`), each view walked once, and each leaf listed once. `exact` is true when
the list is empty. A scope derived at run time is exact wherever its views' entries for its principal are, and may be
where they aren't, since the request's facts can remove a widened rule.

`describePolicy` returns all of it as plain data:

```text
Description = { "required": { "viewerFacts": [Name ...], "rowFacts": { Name: [Name ...1+] ... },
                              "loaders": [Name ...] },
                "delegations": [ { "from": ViewId, "to": ViewId } ... ], "delegationDepth": integer,
                "resources": { Name: { "tiers": [Tier ...], "writes"?: WritesInfo,      (section 14)
                                       "views": { Name: { "columns": [Name ...],
                                                          "allow": [RuleInfo ...], "deny": [RuleInfo ...],
                                                          "boundary": [RuleInfo ...],
                                                          "scope": { "user": Exactness, "service": Exactness,
                                                                     "unboundedService": Exactness } } ... } } ... } }
Tier        = { "tier": integer, "readByDeny": boolean } and one of
              { "kind": "viewer", "name": Name }
            | { "kind": "row", "name": Name, "key": [Name ...1+], "relation": "key" | "keyAndSubject" | null }
            | { "kind": "visible", "name": string, "view": ViewId, "via": [Name ...1+], "self": boolean }
RuleInfo    = { "name": Name, "tier": integer, "columns": [Name ...], "copySafe": boolean, "code": boolean,
                "scope": Exactness }
Exactness   = { "exact": boolean, "widened": [ { "path": string, "reason": WidenReason } ... ] }
ViewId      = "resource.view"
```

`rowFacts` has an entry only for a resource with a required row fact. A view's `columns` are as declared, and its rule
lists in declaration order. `readByDeny` says whether a deny rule reads the tier's fact (for a self-delegation, which
needs no source, it is informational).

## 6. Partial evaluation

A condition is evaluated against the facts available so far. Its value is true, false, unknown (with its causes), or
**waiting**, carrying the set of tiers it waits on. Waiting means not decided yet; unknown is final.

- A fact whose tier has no source is unknown (`missing-source`) at every tier. Otherwise it is waiting on its tier
  until that tier has loaded it for the row.
- A comparison: if an operand is null, it is unknown at once, with the cause `null`, and also the causes (and the
  fact without a source) of the other operand when that one is unknown; another operand still waiting isn't waited
  for. Otherwise, if an operand is waiting, it waits on the union of its operands' tiers. Otherwise, if an operand is
  unknown, it is unknown with the operands' causes. Otherwise it follows section 4. `isNull` of a waiting operand
  waits, of an unknown one is unknown, and else tests for null. (An operand is unknown only when it reads a fact
  without a source, which holds at every tier, so the causes never depend on what has loaded.)
- `visible(B, via)`, in this order: false when a via value is null (there is no such row); unknown (`outside-scope`)
  when B isn't in the principal's scope; unknown (`missing-source`) when B's resource has no `load` (for a delegation
  that isn't a self-delegation). These need no load and hold at every tier. Otherwise it waits on its tier, and then is
  B's **standing** for the row it points to: true when allowed, false when definitely denied or when the row doesn't
  exist, and otherwise unknown with the causes of B's unknown rules (section 7.4).
- A code rule is unknown (`missing-source`) when a declared fact has no source, else waiting on its declared facts'
  tiers until all have loaded; then its implementation runs with the declared columns (as handed in), the declared facts
  (as loaded), and `{now, subject}`; a binding that takes encodings of its own (section 4) may give the value each
  stands for instead. It must return a boolean. It may run more than once for a row in a call (an
  implementation may also keep its first result): only its audit entry, listing each key once, shows it ran. A code rule
  that throws (or returns an error, in a language that has them) fails the call with that error, unchanged (section 9).
- `and`: false if any part is false; else waiting on the union of the waiting parts' tiers, if any; else unknown if any
  part is (with the union of their causes); else true. `or` dually. `not` negates a boolean and keeps unknown and
  waiting. `const` is its value. Parts are evaluated in order; a decisive part stops the evaluation of the rest.

A fact of tier `k` is available to an evaluation at tier `t` only if `k ≤ t`, it has a source, and its value for the
row is in the gate's memo (section 7.5), whichever call or row caused the load. Because of this, a rule's value at a
tier depends only on the row, the facts, the principal's scope and which sources exist, never on which other rows or
calls caused a load: a value memoized by an earlier call still counts only from its own tier on.

## 7. The gate

A gate is created per request with:

- `principal` (section 7.1);
- `now`: a safe integer, milliseconds since the epoch, fixed for the gate;
- `sources`: viewer fact loaders by name, and per resource an optional row `load` and row fact loaders by name;
- `audit`: a sink receiving audit entries (section 7.6), required;
- `loadConcurrency`: how many loads one call may have in flight at once (section 7.5), a positive safe integer, 1 when
  not given. An implementation whose integers have no absent value may read its zero value as not given.

Creation fails (`usage`) when an input isn't valid or a required source (section 5) is missing; a gate that couldn't
deny never starts. A gate that has applied a write is **spent** (section 7.5). An input isn't valid when the principal
isn't (section 7.1), `now` isn't a safe integer, there is no audit sink, `loadConcurrency` is given and isn't a positive
safe integer, or `sources` names a viewer fact, resource or row fact the policy doesn't declare, gives a resource
anything but `load` and `facts`, or gives a source that isn't a loader. A source left out is simply not given, and so is
one whose value is the language's absent value (`undefined` in JavaScript, a nil function in Go). The order of these
checks isn't specified, since each fails with `usage`. The gate then audits an unbounded-service principal.

### 7.1 Principals

| Kind                | Fields                    | Subject | Rules in play per view      |
| ------------------- | ------------------------- | ------- | --------------------------- |
| `user`              | `id`                      | `id`    | the view's allow rules      |
| `delegated`         | `user`, `agent`, `scope`  | `user`  | the view's allow rules      |
| `service`           | `name`, `about`, `scope`  | `about` | the view's boundary rules   |
| `unbounded-service` | `name`, `reason`, `scope` | null    | none: allowed unless denied |

Deny rules always apply. `scope` is a list of view ids (`resource.view`) and write op ids (`resource.create`,
`resource.delete`, `resource.<op>`, section 14); a view outside it is denied before any rule runs, and at a delegation
hop is unknown (section 6), so a delegated principal never exceeds the intersection of its scope and the user's rights,
in a deny rule or under a `not` too. A write op outside it denies every check of that op's rule sets. Every id in a
scope names a view or write op of the policy (else `usage`); an id listed twice counts once. In a write's decision, a
service plays its subject's allow rules, not its boundary rules (section 14). The subject has the policy's subject type, and
`name`, `agent` and `reason` are non-blank strings (section 2). A principal has exactly the fields of its kind: any
other field is a `usage` error, as for sources, since a `user` carrying a `scope` would otherwise keep the user's full
rights. A field holding the language's absent value is not given.

A scope is used as given, never widened: a view in it whose rules delegate to a view outside it sees less than the view
alone would suggest. An implementation offers **closing** a scope, an explicit call that returns the ids listed followed
by every view their deny, allow and boundary rules reach through `visible`, directly or through others, each once in the
order first reached (a write op reaches the views `describePolicy` lists for it, section 14, and on from them), so the
app can grant a view in full and still see in its own code exactly what it granted.

### 7.2 Loaders

All loaders receive a context `{subject, now}`.

- A viewer fact loader returns the fact's value.
- A row fact loader receives a list of distinct keys (objects of the fact's key columns) and returns a list of answers,
  each `{key, value}`: exactly one per key asked, in any order. The gate matches an answer to a key by the values of the
  fact's key columns in the answer's `key`, read as rules read them (section 4), so two encodings of one value are one
  key. It never matches by place in the list: a value says nothing of whose it is, so an answer out of place would be
  read, unnoticed, as another key's. Other fields of an answer or its key aren't read.
- A row `load` receives keys of the resource's key columns and returns a list with, per key and in order, the row or
  null when it doesn't exist. A row holds its own key, so one out of place is noticed (below).
- Null is an answer. Each of these is an error (`loader`), whatever the other answers are, and fails every key the load
  asked for (section 7.5), so the gate fails closed:
  - not returning a list, or, from a row fact loader, an entry that isn't an object with a `key` object;
  - a key asked for with no answer, or with an absent value;
  - a key answered twice, even with equal values;
  - an answer for a key that wasn't asked for, or whose `key` lacks a key column or holds a value not of its type;
  - a value of the wrong type;
  - from a row `load`, fewer or more answers than keys, or a row whose key differs from the one asked.

  When a load has several, which one the error reports isn't specified. A viewer fact loader that returns no value
  (absent) is an error too.
- **Absent is not null.** In JavaScript an absent answer is `undefined`. An implementation in a language with no value
  apart from null for this gives its loaders another way to leave a key unanswered, such as leaving out its answer, a
  found flag or an optional per answer, or a marker value; it never reads an absent answer as null, since that would
  turn a broken loader into an answer.
- A loaded row is checked for what the gate reads or returns of it, like a row handed in: for `read`, the columns a
  handed-in row needs for those views (section 7.3); for a delegation, the key and the columns of the target view's
  rules, and of the rules of views they reach by self-delegation, but not the views' own columns, which aren't
  returned. Other columns aren't read. A mismatch is a `loader` error of the call that reads the row; the row stays
  memoized, so every later call reading it fails the same way (the load itself didn't fail, section 7.5).
- A loader that throws (or returns an error) fails the call with that error, unchanged: the gate didn't find the
  loader breaking its contract, it was told of a failure (section 9).
- A relational fact's loader answers from its relation: for each key, the elements of the matching rows, the one
  matching row's fields (null for none), or whether a row matches; for `keyAndSubject`, matching the context's subject
  too. The gate can't check this; a scope (section 12) is exact only when it holds.

### 7.3 Calls

Every call of this section but `unsafeBypass` and `unsafeUncheckedAggregate` takes the views asked for as
`{views, optional?}`: `views` lists one or more **required** views (a row is returned only when all are allowed), and
`optional` lists views each reported as granted or not. A call's units are its rows in order, and for each row its
required views, then its optional views, each in the order given. Naming no required view, an unknown view, or a view
twice is a `usage` error.

Rows handed in must have, valid for their types, the key, the columns of the requested views, and the columns of every
deny, allow and boundary rule of those views (section 5), and likewise of every view they reach by self-delegation;
otherwise it's a `row` error. The columns needed depend only on the views, never on the principal or its scope, so a
view outside the scope needs its columns too. `fromCopies` needs only the key, the views' columns, and the columns of
their copy-safe rules (section 10).

**Snapshots.** A call reads each column it needs from a row once, when it checks the row, and from then on works only
with what it read: rules, the keys of the facts and delegations it loads, and the row it returns all come from that
snapshot, never from the row again. A loaded row is kept, in the memo, as the loader returned it at the time. So a row
whose object changes while the gate awaits a loader (an ORM refreshing an entity in place, say) changes nothing the
gate decides or returns: a returned row holds exactly the values it was decided on.

**Request fields.** A call's request (its `{views, optional?}`, a walk's or count's options, an unsafe call's
`{reason}`) has only the fields the call takes, as a write request has only its op's (section 14.3): when it is an
object, a field it doesn't take is a `usage` error naming the first other, in code-unit order, so a misspelt field
fails rather than being ignored. `filter`, `require`, `read`, `explain` and `fromCopies` take `views` and `optional`;
`fromKeys` those and `mode`; `scope` only `views`; `unsafeBypass` and `unsafeUncheckedAggregate` (and `unsafeRawWrite`,
section 14.3) only `reason`; `page`, `countVisible` and `countExact` the options section 7.7 lists for them.

A call checks its arguments before reading any row, so a `usage` error wins over a `row` error: the resource, then the
request's fields, then the views (or, for `unsafeBypass` and `unsafeUncheckedAggregate`, the reason), then that `rows`
is a list (for `read`, the key, then that the gate has a `load` for the resource; for `fromKeys`, that the keys are a
list, then each key in order, then, when there is one, that the gate has a `load`), then each row in order.

- `filter(resource, rows, {views, optional?})` returns the visible rows, in order, and how many were dropped.
- `require(resource, rows, {views, optional?})` returns every row, or fails (`denied`) carrying the verdict of every
  denied required (row, view), in row order then view order.
- `read(resource, key, {views, optional?})` loads the row by key (memoized) and gates it; a row that doesn't exist and a
  row that is denied are both `{found: false}`, so existence never leaks. The key must name exactly the key columns, and
  the gate must have the resource's `load` (else `usage`).
- `fromKeys(resource, keys, {views, optional?, mode})` reads only the key columns of each object handed in, loads each
  row by key (memoized) and gates the rows. It is for rows a query returned without the gate's say over what it
  selected (raw SQL, an ORM): any other field of such an object may come from another row, so none is read. `mode` is
  required, `filter` or `require` (else `usage`, checked after the views): whether a denied row is dropped or fails the
  call is always the caller's explicit choice. With `filter` it returns as `filter` does, a key with no row counting
  as denied; with `require`, as `require` does, a key with no row denied for each required view with a verdict
  decided by `not-found` (definite, tier 0, every rule `not-evaluated`, no reasons), in key order among the others.
  Each key must be an object with a valid key (else `usage`), and when there is a key to load, the gate must have the
  resource's `load` (else `usage`; an empty list needs none). A key handed in twice gives its row twice.
- `explain(resource, rows, {views, optional?})` returns a verdict for every unit, in order (section 8).
- `fromCopies(resource, copies, {views, optional?})` decides from copies (section 10).
- `unsafeBypass(resource, rows, {reason})` audits a bypass and then returns the rows unchecked, as handed in. The
  reason is required and non-blank. Each row must be an object with a valid key (else `row`), which the audit entry
  lists; nothing else of it is read.
- `scope(resource, {views})` returns the scope of the views for the principal (section 12). It takes only required
  views (`optional` is a `usage` error) and reads no row.
- `unsafeUncheckedAggregate(resource, {reason}, run)` audits an unchecked aggregate and then calls `run` (a function
  of the host language, with no arguments) and returns what it returns. It is for a fixed aggregate the gate can't
  check row by row, such as a total across every principal. The reason is required and non-blank, and `run` must be a
  function (else `usage`, checked after the reason and before the entry is audited).

A returned row has the key columns and every required view's columns as fields, and `views`, mapping each optional view
to `{granted: true, value: <the key and that view's columns>}` or `{granted: false}`. The results:

```text
filter     -> { "visible": [Row ...], "deniedCount": integer }
fromKeys   -> as filter (mode filter) or as require (mode require)
require    -> [Row ...]                         (one per row handed in, in order)
read       -> { "found": false } | { "found": true, "value": Row }
explain    -> [Verdict ...]                     (one per unit, in order)
fromCopies -> { "allowed": [Row ...], "denied": [Key ...], "recheck": [Key ...] }   (each in the order handed in)
unsafeBypass -> [row ...]                       (the rows as handed in)
scope      -> Scope                             (section 12)
Row        = { <key and required views' columns>..., "views": { Name: { "granted": false }
                                                                   | { "granted": true, "value": object } ... } }
Key        = { <key columns> }
```

### 7.4 Deciding a row and view

Each call decides every (row, view) asked for, as **units**, for one resource at a time. Each unit holds a state per
deny rule and per rule in play: value (initially not evaluated) and outcome (`allow`, `deny`, `no`, `unknown`, or
none). A deny rule **holds** when its outcome is `deny` or `unknown`.

A unit is in one of three states. **Undecided**: it has no decision yet. **Decided**: it has its decision, which
never changes, and in normal mode nothing more of it is evaluated. **Settling**: in a delegation's nested evaluation
only, it is decided `deny` but not definite, and is still evaluated until it is definite or has no relevant rule left
(**Settling**, below), since the delegation reads the difference. The steps below take each unit from undecided to
decided, or to settling and then decided.

A unit outside the principal's scope is decided at once: `deny`, decidedBy `outside-scope`, not definite, tier 0,
every rule `outside-scope`. Every other unit is **active**. Then, for `t = 0, 1, …, number of tiers`:

1. If `t ≥ 1`: the rows that need tier `t` are those of active units with a relevant rule waiting on `t`. If any,
   load it for them (section 7.5).
2. Step every active unit, in order.
3. Stop if no active unit has a relevant rule left. (So every unit is stepped at `t = 0`, even one with no rule.)

A rule is **relevant** to a unit while it has no outcome and:

- the unit is undecided, and it is a deny rule, or a rule in play before one has held;
- in explain mode, always;
- the unit is **settling** (below), and it is a deny rule, or a rule in play while every rule in play is `no` or
  without an outcome.

A **step**:

1. Evaluate each deny rule without an outcome, if the unit is undecided or settling, or in explain mode: when it was
   never evaluated, or it waits on `t`. True gives outcome `deny`, false `no`, unknown `unknown` (with its causes,
   and the facts without a source it read, in tier order).
2. If undecided and a deny rule holds: decide `deny`, decidedBy the first deny rule in declaration order with outcome
   `deny`, or if none, the first with `unknown`, at tier `t`. It is **definite** when some deny rule has outcome
   `deny`.
3. Evaluate rules in play without an outcome, in declaration order, the same way (true gives `allow`, false `no`,
   unknown `unknown`). Which of them, by the first case that applies:
   - in explain mode, every one;
   - if undecided and no rule in play has held: each until one has outcome `allow`, leaving the rest;
   - if settling: each while every rule in play is `no` or without an outcome;
   - otherwise, none.

   When the unit is undecided after step 2 and no rule in play has held yet, the first rule (in declaration order)
   that this step gives outcome `allow` **held**, in explain mode too. Once a rule has held, it stays the one that
   held.
4. If still undecided:
   - if a rule held, or the principal is an unbounded service, and no deny rule is without an outcome: `allow`,
     decidedBy that rule (`allow`, or `boundary` for a service), or `unbounded-service`; always definite;
   - otherwise, unless the principal is an unbounded service (which has no rules in play, and waits for its deny
     rules), if every rule in play has an outcome and none held: `deny`, decidedBy `no-allow` (even with deny rules
     still pending: nothing could allow it), definite when every rule in play is `no`.
5. If settling: the unit becomes definite once a deny rule has outcome `deny`, or (unless the principal is an
   unbounded service) every rule in play is `no`.

Every unit is decided by the last tier, because deny facts always have sources and nothing waits on a tier without
one. Normal mode stops evaluating a unit once decided (its other rules stay `not-evaluated`).

**Settling.** A unit decided in a delegation's nested evaluation (below) that is denied but not definite is
**settling**: it keeps being evaluated after the decision until it becomes definite or has no relevant rule, since
`visible` reads the difference. Its decision, decidedBy and tier stay as decided. Its **standing** is then true when
allowed, false when definite, and otherwise unknown, with the union of the causes of its rules with outcome `unknown`.
For example, a unit denied `no-allow` because its only allow rule is unknown still loads its deny rules' facts, and is
false once one of them holds; a unit denied by an unknown deny rule still evaluates its rules in play, and is false
once all are `no`; a unit whose rule in play held, or became unknown, has nothing left that could make it definite.
Top-level units don't settle: a denial on unknowns stays a denial, its verdict not definite (in explain mode too,
where its other rules are still evaluated), and its rules show why.

**Delegations.** Loading tier `t` for a delegation `visible(B, via)` from a resource other than B's (or via other
columns than the key): take the via values of the needing rows (none is null, and B is in scope, or the delegation
wouldn't wait); skip keys whose standing for B is memoized (section 7.5), which aren't decided again; load the remaining
distinct keys through B's resource `load`, in the order first needed (rows memoized from earlier loads aren't loaded
again); decide view B for the rows found, as one nested evaluation of B's resource in normal mode, with the same
principal, settling; record each key's standing (missing rows: false). A self-delegation instead decides view B for the
needing rows themselves, as a nested evaluation of the same resource, settling. Nested evaluations load what they need
as they go, inside the outer tier.

### 7.5 Load order and memo

Loads happen exactly when section 7.4 says (for a scope, section 12), so the sequence of loader calls (the **load log**)
is part of conformance. Within a call, each load finishes before the next starts, except loads that don't depend on each
other, which are only a scope's viewer facts: up to `loadConcurrency` of those are in flight at once (section 12). Every
other load asks only for what the loads before it left undecided (section 7.4), so those never overlap. With
`loadConcurrency` 1 the load log is exactly as this section and section 12 order it; with more, the same loads are made,
each asked once and started in that order, but the order in which loaders in flight together are entered isn't part of
conformance, as with concurrent calls (below). Each load asks only for what isn't memoized: a viewer fact once per gate;
a row fact for the distinct keys (of the fact's key columns) of the needing rows, in the order of those rows, skipping
keys already loaded; rows by key likewise. A load with nothing left to ask makes no call.

A relational fact's key that matches no row (section 1: a null key column, or any key of a `keyAndSubject` fact when
there is no subject) is never asked: it has the fact's absent value, counts as loaded from its tier, and appears in no
load-log entry. A fact that declares no relation is asked for every key, null columns and all.

A gate memoizes, for its lifetime: viewer facts; row facts by (resource, fact, key); rows by (resource, key); and the
standings of delegations that aren't self-delegations, by (rules in play, view, key): a service's standings in a read
(boundary rules) and in a write (its subject's allow rules, section 14) are kept apart. A self-delegation's target is the
row at hand, whose contents can differ between calls, so its standing is never memoized; nor are verdicts. A memoized
value counts as loaded for every row with that key, from its tier on (section 6), so memoized values never change a
decision: results don't depend on what was asked before.

A load that fails (a `loader` error, or an error the loader threw) fails every key it asked for, for the gate's
lifetime: a later call that needs one of those keys fails the same way, without asking again. A gate serves one
request, which a retry would start over.

**Concurrent calls.** A gate's calls may run at the same time. A load in flight is shared: a viewer fact, row fact
key or row key that another call has already asked for is awaited, not asked again, so concurrent calls never load a
key twice, and a key whose load failed fails every call that needs it. Where a call can be canceled, one that is stops
waiting, and the load goes on for the calls that still need it. When none does, the implementation may cancel the
load: it then counts as never asked, so a later call asks again, and the canceled call returns only once the loader
has. The load log above is defined for calls made
one after another; with concurrent calls its entries interleave by timing, but no key appears twice. `read` doesn't
batch across calls: concurrent `read`s of different keys are separate loads, so read many rows with `filter` or
`require` instead.

**A spent gate.** A gate that has applied a write, through `apply` or `unsafeRawWrite` (section 14), is spent: every
call on it after that, of any kind, fails with `usage` before doing anything, and the app creates a new gate for
whatever comes next. Calls already in flight finish. A write can change any fact or row the gate has memoized, and the
gate can't know which, so keeping the memo would decide later calls on what the write changed; forgetting only some of
it would be a stale read no test could see.

The load log, as the test vectors record it: `{"fact": name}` for a viewer fact, `{"resource": r, "fact": f, "keys":
[...]}` for a row fact batch, `{"resource": r, "keys": [...]}` for a batch of rows.

### 7.6 Audit

The sink may be asynchronous. Within one call, the call's entries are written one at a time, in the order below,
each awaited before the next. Calls running at the same time, on one gate or on several, may write at the same time,
so a sink must tolerate concurrent writes.

- An unbounded-service entry is written when the gate is created: a sink that throws fails creation, and every call
  awaits the write before anything else, so a sink that rejects fails every call. (With a synchronous sink, creation
  writes it, and there is nothing for calls to await.) Three calls check something first, so a `usage` error of theirs
  comes before the sink's rejection: `page` its `limit`, and `apply` and `unsafeRawWrite` their arguments, up to
  spending the gate (section 14.3). Every call refuses a spent gate first.
- A bypass entry is written before `unsafeBypass` returns; if the sink rejects, the call rejects and the rows aren't
  returned.
- An unchecked-aggregate entry is written before `unsafeUncheckedAggregate` calls `run`; if the sink rejects, the call
  rejects and `run` isn't called.
- A raw-write entry is written before `unsafeRawWrite` runs its write, after the gate is spent; if the sink rejects,
  the call rejects and the write isn't run.
- Code-rule entries are written after the call's evaluation, also when it failed; if the sink rejects, the call
  rejects with that rejection. A write's evaluation is all of `authorize` or `authorizeMany` (section 14).

A delegation's standing is memoized (section 7.5), so a code rule run in a delegation's nested evaluation is audited by
the call that ran it, not by later calls that reuse the standing.

The sink receives:

- `{kind: "unbounded-service", principal, reason, now}` when a gate is created for one;
- `{kind: "bypass", principal, resource, keys, reason, now}` on each `unsafeBypass`;
- `{kind: "unchecked-aggregate", principal, resource, reason, now}` on each `unsafeUncheckedAggregate`;
- `{kind: "raw-write", principal, resource, reason, now}` on each `unsafeRawWrite`;
- `{kind: "code-rule", principal, resource, rule, keys, now}` once per public call and code rule it ran, in the order
  each code rule first ran in the call. `rule` is the code rule's name (not the name of the rule that uses it), and
  `resource` and `keys` are those of the rows it ran for, each key once, in first-run order: in a delegation's nested
  evaluation, the target resource's. A run is recorded as it starts, so a run that throws is audited too, and the
  entries are written also when the call then fails.

### 7.7 Pages and counts

Listing and counting build on `scope` and the gate's decisions, over candidate rows from a **fetcher**: a function of
the app's that, given `{after, limit, scope, order}`, returns a list of at most `limit` rows of the resource that come
strictly after the position `after` (from the start for `null`), or `{keys}`, an object with that one field: a list of
at most `limit` positions of such rows, for a query the gate has no say over (a join, whose other columns may come from
another row). Without an order (`order` is `[]`) the rows come in an order of the fetcher's own, and a **position** is a
key; with one, they come in that order (below), and a position is the key's columns and the order's columns. The gate
loads positions as `fromKeys` loads keys: it reads only each object's position columns (an invalid position is a
`loader` error), loads the rows by key through `load` (memoized; without a `load`, `usage`, once a batch holds a key),
and gates them, a key with no row being a candidate that isn't visible. A candidate's position is read from the row
the fetcher returned, or from the position it named, never from a row loaded, so the walk goes on from a key whose row
is gone. A row the fetcher returns is checked as `filter` checks
one, so one that isn't valid (not an object, or a column missing or not of its type) is a `row` error. The fetcher may use the scope to select fewer rows or ignore it: the gate decides
every row either way, and doesn't check the order (a row updated between fetches could make a correct fetcher look
wrong). A fetcher that returns something other than a list or `{keys}`, or
more rows or keys than asked for, is a `loader` error. So is one that doesn't advance. A walk (one `page` or
`countVisible` call) remembers each key it was handed, `after`'s included, with every position it was handed at
(positions equal when each column's value is, as rules read them). A batch's candidates are all checked (rows as
`filter` checks them, positions as above) before any is gated; then each, in order, is matched against what the walk
remembers. A candidate whose key was handed before at the same position fails the call (`loader`), before anything of
its batch is gated, counted or returned. A candidate whose key was handed before only at other positions is a row whose
order values changed between fetches (only an ordered walk can meet one; without an order a position is the key): it
is **skipped**, so it isn't loaded, gated, counted or returned again, and its first sighting stands. A skipped
candidate is still a candidate: it counts toward its batch's length (so a batch shorter than `batchSize` is still the
end), and its position is the one the walk goes on from, and may be `nextCursor`. Without this, a fetcher that returns
the same batch again would loop until `maxFetches`, counting its rows each time; with it, a fetcher that returns the
same keys with ever-changing order values runs to `maxFetches` without counting any row twice. (Whether a position
comes before the cursor isn't checked, for the reason above.) Each takes `{views}` as `scope` does (a page also
`optional`), and the views must be valid before anything is fetched.

- `page(resource, {views, optional?, fetch, cursor, limit, after?, batchSize?, maxFetches, order?})` derives the scope
  once, then fetches up to `maxFetches` batches of `batchSize` candidates (default `limit`), each after the position of
  the last candidate before it (starting after `after`, default `null`), and gates each batch as `filter` does. It
  stops at the `limit`-th visible row, at a batch shorter than `batchSize` (the end), or after `maxFetches` batches. It
  returns `{visible, nextCursor}`: the visible rows in order, and the position of the last candidate it looked at, or
  `null` when it reached the end. A page may hold fewer than `limit` rows, or none, and still have a `nextCursor`: the
  fetches ran out first. `nextCursor` may be the position of a row the principal can't see.
- `countVisible(resource, {views, fetch, cursor, batchSize, maxFetches, after?})` does the same without a limit and
  returns `{count, nextCursor}`, so a count over more than `maxFetches` batches continues from `nextCursor`. A count has
  no order and no optional views: either given is `usage`, as any field a call doesn't take is (section 7.3), and its
  fetcher is asked with `order` `[]`.

**Order.** A page's `order` is a list of `{column, direction, nulls?}`, `direction` `asc` or `desc`; without one, the
order is the fetcher's own. Rows come in the order of the first column, then the next for rows equal in it, and so on,
then by the key's columns ascending, so no two rows tie. `asc` is ascending (integers and timestamps by value, strings
by code unit, `false` before `true`); a null comes before every value when `nulls` is `first` and after every value
when it is `last`, whatever the direction. Each column must be a key column or a column of one of the page's required
views (`usage` otherwise), since ordering by a column the principal can't read would show its values through the order
of the rows it can; it must be scalar, not a set, and named once. `nulls` is required for a nullable column and refused
for one that is never null (`usage`). An entry with another field, or a `direction` other than the two, is `usage`.
The order is checked after the views, before anything else of the call. A position's columns are the key's, in key
order, then the order's that aren't key columns, in order. The fetcher gets the order as checked.

- `countExact(resource, {views, count})` is a `usage` error unless the policy makes the scope of every view asked for
  exact for the principal's kind, as `describePolicy` reports it (`user` for users and delegated principals, `service`,
  `unboundedService`), before loading anything; then it derives the scope, calls `count` with it, and returns its
  answer, which must be a non-negative integer (else `loader`). Exactness is judged from the policy alone, never from
  the request's viewer facts (which may make a scope exact at run time that the policy doesn't), so an endpoint that
  counts works for every principal of a kind or for none.

`limit`, `batchSize` and `maxFetches` are positive integers (an infinite `maxFetches` is a `usage` error: a fetcher that
never ends would run forever), and `after` is `null` or a position: exactly its columns, each value of its column's
type, so null only in a nullable order column (else `usage`, checked as `read` checks its key). A cursor usually comes
back from a client, and a value of another type would otherwise reach the fetcher's query. Nothing here depends on
time: the number of fetches is the caller's. A position, `after` and `nextCursor` hold values as rules read them
(section 4): a time as its epoch milliseconds.

**Cursors.** A cursor names a row the principal may not see, and in an ordered page holds its order columns' values,
and comes back from a client that may have changed it. So `cursor` is required, and says how cursors cross to the
caller: a **seal**, two functions of the app's, `seal(position)` returning a string and `open(string)` returning a
position, which seal with a secret of the app's own (the gate holds none); or the explicit `unsafePlain`, for plain
positions, which show the last candidate's order values to whoever holds the cursor. With a seal, `nextCursor` is
`seal` of the position (a `seal` that returns no string is `usage`), and `after`, when not `null`, must be a string that
`open` turns back into a position: `after` that isn't a string, or that `open` throws on, is `usage`, and what `open`
returns is checked as `after` is above. The fetcher always gets the position. A seal is a function of the binding, so
the test vectors page with `unsafePlain`. A position is checked for its columns and types, not for where it came from,
and a cursor is only meaningful for the resource, order and fetcher of the walk that made it: one from a page of the
same columns in another order (`asc` for `desc`) or by another fetcher is accepted and continues from the wrong place.
Every candidate is still gated, so nothing leaks, but the gate can't tell. An app whose clients choose the order binds
its seal to the listing (for example, sealing with the order as associated data), so a cursor from another listing
fails to open.

## 8. Verdicts and explain mode

```text
Verdict   = { "resource", "key", "view", "decision": "allow" | "deny" | "recheck",
              "decidedBy": { "kind": "allow" | "deny" | "boundary", "rule": Name }
                         | { "kind": "no-allow" | "outside-scope" | "unbounded-service" | "needs-fresh-row"
                                     | "not-found" },
              "definite": boolean,
              "tier": integer,
              "rules": [ RuleOutcome ...],
              "reasons": [string ...] }
RuleOutcome = { "kind": "deny" | "allow" | "boundary", "rule": Name,
                "outcome": "allow" | "deny" | "no" | "not-evaluated" | "needs-fresh-row" | "outside-scope" }
            | { "kind": "deny" | "allow" | "boundary", "rule": Name, "outcome": "unknown",
                "causes": [Cause ...1+], "missingFacts"?: [Name ...1+] }
Cause     = "missing-source" | "null" | "outside-scope"
```

`rules` lists the view's deny rules, then the rules in play, each in declaration order. An `unknown` outcome lists its
causes in code-unit order, and `missingFacts` names the tiers of the rule's own resource without a source that it read
(section 5): facts, a code rule's declared facts among them, by name, and a delegation whose target resource has no
`load` by its tier name (`visible(resource.view, via col)`), in tier order, when there are any. A missing source deeper,
inside a delegation's nested evaluation, adds only the cause. `definite` is as decided in section 7.4: true for an
allow, and for a denial that rests on no unknown; a `recheck` is never definite. `reasons` is the deciding deny rule's
reason, or for `no-allow` the reasons of the rules in play that have one, without duplicates, in order; otherwise empty.

**Explain mode** decides with the same procedure, but every rule in play keeps being evaluated (and its facts loaded)
until it has an outcome, after the unit is decided. Because a rule's value at a tier depends only on the facts of
tiers up to it (section 6), and the deciding rule and tier are fixed by the same steps, explain mode gives the same
decision, decidedBy, definite and tier as normal mode. Delegations inside it are decided in normal mode, settling.

## 9. Errors

| Kind        | When                                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `shape`     | a policy document doesn't match section 2 (with the JSON pointer)                                                 |
| `meaning`   | it doesn't mean something (section 3)                                                                             |
| `usage`     | an invalid gate input or call argument, or a missing required source                                              |
| `row`       | a row the caller handed in lacks a needed column, or has one of the wrong type (a loaded row is a `loader` error) |
| `loader`    | a loader broke its contract (section 7.2)                                                                         |
| `code-rule` | a code rule returned something other than a boolean (an implementation whose types rule that out never has it)    |
| `denied`    | `require` found a denied row, carrying the verdicts                                                               |
| `apply`     | an applier broke its contract: what it returned isn't one row (or null) per row approved, exactly as approved     |

`shape` and `meaning` are the two kinds of one policy error. An error thrown by the application's own code (a loader,
a code rule, the audit sink, an applier) isn't one of these kinds: the call fails with that error, unchanged. A row or
patch of a write that can't be written isn't an error either: it is the `invalid` outcome (section 14).

## 10. Copies

`fromCopies` decides from copies of rows (a cache, a search index) that may be stale. Units are decided as in section
7.4, but only copy-safe rules are evaluated, and only their columns are read from the copy; every other rule has
outcome `needs-fresh-row`. A unit is `recheck`, decidedBy `needs-fresh-row`, when:

- a rule in play held and every copy-safe deny rule is false, but a deny rule isn't copy-safe; or
- no copy-safe rule in play can hold, a rule in play isn't copy-safe, and every copy-safe deny rule is false.

A copy-safe deny rule holding (`deny` or `unknown`) denies as usual, and an unknown copy-safe allow rule doesn't hold.
An unbounded service has no rules in play, so its unit is allowed when no deny rule holds and every deny rule is
copy-safe, and `recheck` when no copy-safe deny rule holds but some deny rule isn't copy-safe.
A row is `denied` if any of its required views is denied; `allowed` (output as in section 7.3) if every required view
is allowed and no optional view is `recheck`; and otherwise `recheck`, for the caller to read it by key. An optional
view the copy can't decide sends the row to `recheck` rather than reporting it not granted, since reading the row by
key may grant it.

## 11. Test vectors

The vectors are JSON files under `test-vectors/data/`, each an object whose first key is `"specVersion": "0.3"`, so
none nears the size some tools stop formatting at. A case names its policy by id, from `policies.json`:

```text
policies.json          { "specVersion", "policies": { Id: Policy ... }, "code": { Id: CodeRules ... } }
invalid-policies.json  { "specVersion", "invalidPolicies": [ { "name", "policy": any, "code"?: CodeRules,
                           "error": { "kind": "shape" | "meaning", "path": string } } ... ] }
descriptions.json      { "specVersion", "descriptions": [ { "policy": Id, "description": Description } ... ] }
cases/<Id>.json        { "specVersion", "cases": [ { "name", "policy": Id, "world": World, "principal": Principal,
                           "now": integer, "createError"?: ErrorKind,
                           "calls": [ Call ... ], "log": [LoadLogEntry ...], "audit": [AuditEntry ...] } ... ] }
World    = { "facts"?: { Name: value }, "resources"?: { Name: { "rows"?: [row ...],
             "facts"?: { Name: [ { "key": object, "value": any } ... ] } } } }
Call     = { "call": "filter" | "require" | "read" | "explain" | "fromCopies" | "fromKeys", "resource": Name,
             "rows"?: [row ...], "key"?: object, "keys"?: [any ...], "views": [Name ...], "optional"?: [Name ...],
             "mode"?: "filter" | "require", "result"?: any, "error"?: ErrorKind }
         | { "call": "unsafeBypass", "resource": Name, "rows": [row ...], "reason": any,
             "result"?: any, "error"?: ErrorKind }
         | { "call": "scope", "resource": Name, "views": [Name ...], "result"?: Scope, "error"?: ErrorKind }
         | { "call": "page" | "countVisible", "resource": Name, "views": [Name ...], "optional"?: [Name ...],
             "fetch": Fetch, "moves"?: [Move ...], "limit"?: any, "after"?: any, "order"?: any, "batchSize"?: any,
             "maxFetches": any, "result"?: any, "error"?: ErrorKind }
         | { "call": "countExact", "resource": Name, "views": [Name ...], "count": any,
             "result"?: any, "error"?: ErrorKind }
         | { "call": "unsafeUncheckedAggregate", "resource": Name, "reason": any, "value": any,
             "result"?: any, "error"?: ErrorKind }
         | { "call": "authorize" | "authorizeMany", "resource": Name, "request": any,
             "result"?: any, "error"?: ErrorKind }
         | { "call": "apply", "returns": any, "given"?: any, "result"?: any, "error"?: ErrorKind }
         | { "call": "unsafeRawWrite", "resource": Name, "reason": any, "value": any,
             "result"?: any, "error"?: ErrorKind }
Fetch    = "rows" | "keys" | "repeat" | "overfull"
Move     = { "fetch": integer, "key": { Name: any ... }, "set": { Name: any ... } }
CodeRules = { Name: { Name: "even" | "fact" | "throw" ... } ... }      (resource, then code rule)
ErrorKind = section 9's kind | "thrown"
```

Strings that aren't well-formed (section 2) appear in the vectors as JSON escapes of a lone surrogate (`"\ud800"`), where
a policy, a row, a loaded value or a principal must be refused. A harness reads them as written: a JSON decoder that
replaces a lone surrogate with U+FFFD reads another, valid string, so a harness whose language's strings are UTF-8 checks
the escapes in the JSON text before decoding it, and treats a string holding one as not a string.

A call's `views` and `optional` are its argument of section 7.3, held flat: the call gets `{views, optional}`, leaving
`optional` out when the call has none, and a `fromKeys` call its `mode` too, when the vector has one (one without
tests that a missing mode is `usage`). An `unsafeBypass` call gets `{reason}`.

A `page` or `countVisible` call (section 7.7) gets its `views`, `optional`, `limit`, `after`, `order`, `batchSize` and
`maxFetches` as given (each only when the vector has it), `cursor` `unsafePlain`, and a fetcher. Given
`{after, limit, order}` with an empty `order`, its rows are the world's rows of the resource, in the world's order, and
its batch starts after the row whose key columns equal `after` (from the first row for `null`, and empty when no row has
that key). With an order, its rows are the world's rows sorted by that order and then by key (section 7.7), and its
batch starts at the first row after the position `after`, whether or not a row has that position. It returns, by `fetch`:
`rows`, the next `limit` rows; `keys`, `{keys}` of those rows (a whole row serves as a key, since only its key columns
are read); `repeat`, the first `limit` rows whatever `after` is, so it never advances; `overfull`, the next `limit` + 1
rows. `moves` stand for rows a concurrent update changes during the walk: from the fetcher's `fetch`-th call in the
call on (counting from 1), the world's row whose key columns equal `key` holds `set`'s values over its own and comes
last in the world's order, before the fetcher sorts or slices. Moves apply in the order listed, to the fetcher's rows
alone: `load` and the row facts read the world as it is. A `countExact` call's `count` function returns the vector's `count`, and an `unsafeUncheckedAggregate` call gets
`{reason}` and a `run` that returns its `value`.

A write call (section 14) gets its `request` as given. An `apply` call applies the approval of the case's last call
whose result was approved, with an applier that returns `returns`; `given` is what the applier was called with, and is
absent when `apply` fails before calling it. An `unsafeRawWrite` call gets `{reason}` and a `write` that returns its
`value`. An `invalid` result is recorded without its `message`, which isn't specified.

A case runs every call, in order, on one gate created from the case, with sources built from the world: a viewer fact or
row fact is given a loader only if the world has it; a row fact loader answers each key with the world's value (leaving
a key out of the world leaves it unanswered); a resource gets a `load` only if the world gives it `rows`. `log` and
`audit` cover the whole case. A case with `createError` expects creating the gate to fail with that kind, and has no
calls. A world holding a fact or resource the policy doesn't declare gives the gate a source it refuses (section 7).
Each call has a `result` (the call's output as JSON) or an `error` (section 9's kind). `require` results that fail, and
those of `fromKeys` in `require` mode, are `{ "error": "denied", "verdicts": [...] }`. Descriptions are `describePolicy`
output. A `scope` call's result is the scope as section 12 writes it, so an implementation's derivation is checked term
for term; the generated cases also check that every row the gate allows is in it, and only those when it is exact.

**Code rules.** Code rules are host-language functions, so the vectors give each a behavior with a fixed meaning,
which every harness implements: `code` lists them for each policy that has code rules (by policy id, then resource,
then code rule), and an invalid policy's `code` for that policy alone. A policy is defined with those implementations.

| Behavior | Returns                                                                                        |
| -------- | ---------------------------------------------------------------------------------------------- |
| `even`   | true when its first declared column's value is an integer that is even, else false (also null) |
| `fact`   | true when its first declared fact's value is `true`, else false                                |
| `throw`  | nothing: it throws (or returns) an error of the harness's own                                  |

A call that fails with the error a `throw` code rule raised records `"error": "thrown"`.

## 12. Scope

A **scope** is the set of rows a request may see, written as a filter over the resource's rows that a translator turns
into a query: the gate allows a row only if the scope holds for it, and when the scope is **exact**, allows every row
it holds for (given the rows the query reads are the ones the gate would be handed, and each relational loader keeps
its relation, section 7.2). Where a rule can't be written as a filter (it runs a code rule, reads a fact that declares
no relation, compares two row facts, or delegates under a `not`), the scope is **widened** there to true, and says so.
A widened scope is still a superset: the rows a query returns are then handed to the gate, which drops the rest.

```text
Scope     = { "resource": Name, "views": [Name ...1+], "subject": string | integer | null,
              "widened": [Widened ...], "exact": boolean, "branches": [Filter ...], "filter": Filter }
Widened   = { "path": string, "reason": WidenReason }
WidenReason = "code" | "negated-visible" | "opaque-fact" | "two-row-facts"
Filter    = { "const": boolean } | { "and": [Filter ...2+] } | { "or": [Filter ...2+] }
          | { Cmp: [Term, Term] }      Cmp = "eq" | "ne" | "lt" | "le" | "gt" | "ge" | "in" | "intersects"
          | { "isNull": Term } | { "not": Test }
          | { "related": { "fact": Name, "where": Filter } } | { "unrelated": { "fact": Name, "where": Filter } }
          | { "visible": { "view": ViewId, "via": [Name ...1+], "where": Filter } }
Test      = { "in": [Term, Term] } | { "intersects": [Term, Term] } | { "isNull": Term }
Term      = { "column": Name } | { "field": Name } | { "element": true }
          | { "value": string | integer | boolean | [string ...1+] | [integer ...1+] }
```

A row is in the scope when some branch holds and the filter holds, with section 4's three-valued meaning (a row whose
filter is unknown isn't in it), which is SQL's: a translator writes each node as the SQL that means the same. `related`
holds when some row of the fact's relation matches the row (on the fact's key columns, and for `keyAndSubject` on the
scope's `subject`, the principal's) and satisfies `where`, in which `field` is a column of that relation row and
`element` the set element it holds (`EXISTS`); `unrelated` when none does (`NOT EXISTS`); a key with a null column
matches no row. `visible` holds when the row of `view`'s resource whose key is the `via` columns' values satisfies
`where` (`via IN` a subquery of the target, so a null via value is unknown). A value term is never null, and a set value
never empty: the derivation folds both away, since SQL's `x = ANY('{}')` is false where the rule's `in` is unknown for a
null `x`. Sets are distinct and sorted (integers by value, strings in code-unit order), so a scope is the same in every
language.

**Deriving.** `scope(resource, {views})` first loads, through the gate's memo (section 7.5), every viewer fact with a
source that the deny rules and rules in play read, in the requested views and in the views they delegate to within the
principal's scope. It starts the load of each of them that isn't memoized in the policy's `facts` order, every one even
after one has failed, so the load log is the same whether or not one fails. Up to the gate's `loadConcurrency` are in
flight at once, the next starting as soon as fewer are (section 7.5); a fact whose load another call has in flight is
awaited, not asked again, and counts as in flight for this call. When any fails, the call fails once all of them have
settled, with the failure of the first failing fact in `facts` order, not the first to fail in time. It loads nothing
else. A **view's parts** are, for a view outside
the scope, no branches and no denials; otherwise its rules in play's filters as branches, in declaration order (for an
unbounded service, one branch: true), and each deny rule's filter, read negated. A **view's filter** is `and(or(its
branches), its denials)`. The scope's branches are the first requested view's, its filter the `and` of that view's
denials and the other views' filters, in the order requested. A condition's filter is derived with its polarity
(negated under an odd number of `not`s, which are pushed to the leaves: `not and` is `or not`, `not eq` is `ne`, `not
lt` is `ge`, `not gt` is `le`, and the reverse), and with the readings of the facts already grouped (below). In
short, by leaf (the rules after the table are complete; `t` is a term, never a known value):

| Leaf                                 | Filter                                                     | Negated                                                   | Folds when                                                                  |
| ------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------- |
| `const`                              | its value                                                  | the opposite                                              | always                                                                      |
| known values only                    |                                                            |                                                           | always, by section 4; unknown is false, negated or not                      |
| `eq` … `ge` with a term              | `{op: [l, r]}`                                             | the flipped op                                            | a side is a known null: false                                               |
| `in`, `intersects` with a term       | `{op: [l, r]}`                                             | `not(op)`; for `in(t, t)` also `and(not(isNull(l)), ...)` | a known null: false; an empty set: false, negated `and(not(isNull(t)) ...)` |
| `isNull` of a term                   | `isNull`                                                   | `not(isNull)`                                             | of a known value: always                                                    |
| a fact without a source              | false                                                      | false                                                     | always                                                                      |
| a relational set fact `S`            | `related(S, ...)` on `element`                             | `unrelated(S, ...)`, and `not(isNull(x))` for a term `x`  | as `in` and `intersects`                                                    |
| a grouped record or boolean fact `F` | `or(related(F, present), and(unrelated(F, true), absent))` | the same, each reading derived negated                    | each reading folds as its leaves do                                         |
| `visible(V, via)`                    | `V`'s view filter, inline or in `visible`                  | widened, `negated-visible`                                | `V` out of scope or without `load`: false, negated `or(isNull(via) ...)`    |
| a code rule                          | widened, `code`                                            | widened, `code`                                           | a declared fact without a source: false                                     |
| row facts that can't be a relation   | widened, `two-row-facts` or `opaque-fact`                  | the same                                                  | never                                                                       |

- `const` is its value, or the opposite when negated. `and` and `or` (swapped when negated) combine their parts'
  filters.
- An operand is a **known value** when it is a literal, `now`, the subject, a viewer fact with a source (its loaded
  value, or its field), a grouped fact read as absent or a present boolean (below), or a relational fact that matches
  no row for the request (a `keyAndSubject` fact when there is no subject), which is its absent value. A column is a
  `column` term. A fact without
  a source makes the leaf false, negated or not: an unknown is never true, and a deny rule that is unknown at run time
  holds.
- A leaf of known values is folded to true or false by section 4; unknown is false, negated or not. A comparison with a
  known null is false. Otherwise a comparison becomes `{op: [left, right]}` (`op` flipped when negated), with each known
  value as a `value` term. `in` and `intersects` against an empty set are false, or negated `and(not(isNull(t)) ...)`
  for each term `t` that isn't a value (true when there is none); otherwise negated they become `not` of the test, and
  a negated `in` whose sides are both terms (neither a known value) also `and(not(isNull(left)), not(in))`. `isNull` of a term is `isNull`, negated
  `not(isNull)`.
- A leaf reading a relational **set** fact `S` once, with a known value or a term `x` on the other side: `in(x, S)` is
  `related(S, eq(element, x))` and `intersects(x, S)` (either order) is `related(S, in(element, x))`. Negated, each is
  `unrelated` of the same, and, when `x` is a term, `and(not(isNull(x)), unrelated(...))`. A null `x`, or an empty set
  `x` in `intersects`, folds as above.
- A condition reading one relational **record or boolean** fact `F` (once or more) with a source, not yet grouped, that
  can match a row for the request, besides known values, and columns only when it is a single comparison (a junction
  reading columns is derived part by part), and no delegation or code rule, is **grouped**: it is derived twice, once
  reading `F` as present (a boolean is true; a record isn't null, and its fields are `field` terms) and once as absent
  (its absent value), and becomes `or(related(F, present), and(unrelated(F, true), absent))`. At most one relation row
  matches, so this is exact.
- `visible(V, via)`: when `V` is outside the scope, or its resource has no `load` and this isn't a self-delegation, it
  is false, and negated `or(isNull(via column) ...)`. Negated otherwise, it is widened (`negated-visible`): a row that
  isn't visible may be unknown rather than false. Otherwise it is `V`'s view filter: inline for a self-delegation,
  else `visible(V, via, that filter)`, or false when that filter is false.
- A code rule is false when a fact it declares has no source, and otherwise widened (`code`). A leaf reading row facts
  is widened by the first of: two different row facts (`two-row-facts`), a row fact that declares no relation
  (`opaque-fact`), one set fact on both sides (`two-row-facts`).

**An example.** The `sets` case of the vectors (`cases/sets.json`) derives `item.main` for a user whose viewer fact
`myLevels` is `[9, 7, 9]`. Its allow rules are `in(3, levels)` and `intersects(levels, myLevels)`, and its deny rule
`intersects(ranks, [2, 1])`. The scope loads `myLevels` and nothing else. The first rule is a comparison of a known
value and a column: `{"in": [{"value": 3}, {"column": "levels"}]}`. In the second the viewer fact is a known value,
written as a sorted set without its duplicate: `{"intersects": [{"column": "levels"}, {"value": [7, 9]}]}`. These are
the two branches. The deny rule is read negated, and an `intersects` with a term becomes `not` of the test:
`{"not": {"intersects": [{"column": "ranks"}, {"value": [1, 2]}]}}`, which is the filter. Nothing is widened, so the
scope is exact.

**Folding.** A widened part is true, and keeps its `{path, reason}` (the leaf's JSON pointer in the policy document).
`and` is false when a part is false (dropping every part's widenings), else the `and` of the parts that aren't true,
or true when none is left (keeping every part's widenings); a single part stands alone. `or` is true, with no
widenings, when a part is true and widened nowhere; else true when a part is true (keeping the widenings of the parts
that aren't false); else the `or` of the parts that aren't false, or false when none is left. When the `or` of the
scope's branches, or its filter, is false, it has no branches, the filter false and nothing widened. Otherwise its
branches are, when that `or` is true, the one branch true with the `or`'s widenings, and else every branch that isn't
false, with theirs; its `widened` lists the widenings of its branches, then of its filter, each path once (where it
first appears), and it is exact when there are none.

**What exactness assumes.** An exact scope selects exactly what the gate allows only when the datastore agrees with the
gate on two things, which the gate can't see. Equality is code-unit equality, as the gate compares strings: in
Postgres, the `=` of `text` or `varchar` under a deterministic collation, not `char(n)` (which ignores trailing
spaces), `citext`, or a nondeterministic collation, any of which can match a row the gate doesn't. And a relation that
backs a record or boolean fact holds at most one row for each key (and subject) it is matched on, as a unique
constraint ensures; with two, the loader and the query can each pick a different one. A test kit checks a loader
against its relation's rows, and flags such duplicates.

## 13. Translating a scope to SQL

A **translator** turns a scope into SQL that selects exactly the rows the scope holds for (section 12), so a query over
an exact scope returns what the gate allows, and one over a widened scope a superset the gate then narrows. It is
optional, and its API is the implementation's: what is specified is the meaning of the SQL it writes. This section
writes Postgres; another database's translator writes what means the same there.

**Bindings.** The app tells the translator where each resource the scopes read is: its table (and schema), the column
holding each of the resource's columns, and, for each relational fact read, its relation's table, the relation's column
for each of the fact's key columns, for a `keyAndSubject` fact the column holding the subject, for a set fact the column
holding an element, and for a record fact the column of each field. A column or field not listed is the column of the
same name. Bindings that name what the policy doesn't have are a `usage` error when the translator is made, and a scope
that reads a resource or relation they don't bind is one when it is translated. Every name is quoted, so it is read as
written.

**Values.** A value term is always a parameter, never written into the SQL, and carries no cast, so the database types
it from what it is compared with. A `string` is text, an `integer` an integer, a `timestamp` its epoch milliseconds as
a `bigint`, a `boolean` a boolean, and a set an array. The scope's `subject` is a parameter too. Strings must compare as section 4 does, by code unit, so
compared columns need a deterministic collation and no type that compares otherwise (Postgres's `char(n)` ignores
trailing spaces, `citext` case); this is the app's to keep, and outside what a translator can check.

**Time columns.** A binding may say that a `timestamp` column, or a record fact's `timestamp` field, is stored as a time
(`timestamptz`) rather than as epoch milliseconds. Such a column is compared as its floor (section 4), with the other
side of the comparison rewritten instead of the column, so an index on the column still serves. With the column `t` on
the left (a comparison with it on the right is flipped first: `lt` and `gt` swap, as do `le` and `ge`) and the other
side `m`, a time in milliseconds, written `at(m)` as a time:

| Comparison | SQL                              |
| ---------- | -------------------------------- |
| `gt(t, m)` | `t >= at(m + 1)`                 |
| `ge(t, m)` | `t >= at(m)`                     |
| `lt(t, m)` | `t < at(m)`                      |
| `le(t, m)` | `t < at(m + 1)`                  |
| `eq(t, m)` | `(t >= at(m) AND t < at(m + 1))` |
| `ne(t, m)` | `(t < at(m) OR t >= at(m + 1))`  |

`at(m)` is `to_timestamp(m / 1000.0)` for a value (its parameter is `m`, or `m + 1` computed before it is sent) or a
column of milliseconds, and `date_trunc('milliseconds', m, 'UTC')` (plus `INTERVAL '1 millisecond'` for `m + 1`) for another
time column. Each keeps SQL's three values: a null on either side gives null. A key column can't be bound as a time,
since a key is matched with `=`; where a time column is matched with another table's key column (a fact's key, a
`visible` via), it is matched as `floor(extract(epoch FROM t) * 1000)`.

**Each node.** A row is selected when `or(branches)` and `filter` are true for it; no branches is `FALSE`. The SQL of
each node has the node's three-valued meaning, which is SQL's (section 4), so `NULL`s need no special case:

| Node               | SQL                                                                     |
| ------------------ | ----------------------------------------------------------------------- |
| `const`            | `TRUE`, `FALSE`                                                         |
| `and`, `or`, `not` | `AND`, `OR`, `NOT`                                                      |
| `eq` ... `ge`      | `=`, `<>`, `<`, `<=`, `>`, `>=`                                         |
| `in(x, set)`       | `x = ANY(set)`                                                          |
| `intersects(a, b)` | `a && b` (array overlap)                                                |
| `isNull(t)`        | `t IS NULL`                                                             |
| `column`           | the bound column of the row being tested                                |
| `field`, `element` | the bound field or element column of the relation row, inside `related` |

- `related(F, where)` is `EXISTS` a row of `F`'s relation whose key columns equal the row's fact key columns, whose
  subject column equals the scope's `subject` for a `keyAndSubject` fact, and for which `where` is true;
  `unrelated(F, where)` is `NOT EXISTS` of the same.
- `visible(V, via, where)` is the row's `via` columns (as a row value when there are several) `IN` the key columns of
  the rows of `V`'s resource for which `where` is true, `where` reading those rows' columns.

Equivalent SQL is as good: a `related` whose fact has one key column and whose `where` reads no column of the row may
be `key IN (SELECT ...)` or `key = ANY(ARRAY(SELECT ...))` instead of `EXISTS`, since a null key matches no relation
row either way. A query that pages or counts selects the same rows; a count is `count(*)` over them.

**Pages.** A page takes the order of section 7.7 (checked as there, against the scope's views) and `after`, a position
or `null`, and orders the rows by the order's columns and then by the key's columns it doesn't hold, ascending:
`ORDER BY` each with `ASC` or `DESC`, and for a nullable column `NULLS FIRST` or `NULLS LAST` as its `nulls` says (never
Postgres's default, which differs by direction). Each of `after`'s position columns must hold a value of its column's
type (a `usage` error otherwise, as for a page's `after` in section 7.7), since a cursor may come from a client; other
fields are ignored, so a row serves. With the columns of that `ORDER BY` written `c1 ... cn` and `after`'s values
`v1 ... vn`, a row is after the position when:

- every direction is the same and no column is nullable: a row comparison, `(c1, ..., cn) > (v1, ..., vn)` ascending or
  `<` descending;
- otherwise column by column, `after(1)`, where `after(i)` is `beyond(i) OR (same(i) AND after(i + 1))` and `after(n)` is
  `beyond(n)`. For a value `v`, `beyond` is `c > v` ascending or `c < v` descending, `OR c IS NULL` added when nulls
  come last, and `same` is `c = v`; for a null, `beyond` is `c IS NOT NULL` when nulls come first and false (the term
  dropped) when they come last, and `same` is `c IS NULL`.

A page may write each branch of the scope as its own `SELECT`, each ordered and limited the same way, merged by `UNION`
under the same `ORDER BY` and `LIMIT`. A column bound as a time (above) is ordered, and compared with a position, as
`date_trunc('milliseconds', c, 'UTC')`, the millisecond a position holds: ordered by its microseconds, rows within one
millisecond would come in another order than their positions, and a page would skip or repeat them. A position's time
is `to_timestamp(v / 1000.0)`. An index serves that order only as an expression index on it, which the time zone
argument allows: without it, `date_trunc` of a `timestamptz` depends on the session's time zone, so can't be indexed.

**Testing.** The test vectors stop at the scope (section 11): SQL is checked against a database. Each implementation
property-tests its own translator against Postgres: for random policies, worlds and principals, the rows its SQL
selects (as a filter, page by page, and counted) hold every row the gate allows, and only those when the scope is
exact.

## 14. Writes

A resource with `writes` can have rows created, updated and deleted through the gate. The gate decides a write and
returns an **approval**; the app's **applier** then writes exactly what was approved, and the gate checks that it did.
The gate never writes: what the database does is the app's, and what the app reports back is checked, never trusted.

```text
Writes      = { "target": Name, "references": { Name: RuleSet ... }, "groups": { Name: Group ... },
                "create": { "rules": RuleSet, "after": After }, "update": RuleSet, "delete": RuleSet,
                "ops": { Name: { "groups": [Name ...1+], "after": After } ... },
                "upsert"?: { "scopedBy": Name } }
RuleSet     = { "allow": [Rule ...], "deny": [Rule ...] }
Group       = { "columns": [Name ...1+], "rules": RuleSet }
            | { "columns": [Name ...1+], "transitions": [ { "from": Scalar, "to": Scalar, "rules": RuleSet } ...1+ ] }
            | { "columns": [Name ...1+], "leave": RuleSet, "enter": RuleSet }
After       = { "keepsVisible": Name } | { "mayLoseVisibility": non-blank string }
Scalar      = string | safe integer | boolean
```

A group with `transitions` is a **transition table**, one with `leave` (or `enter`) a **move**, and any other has
plain `rules`; each is then held to that form's keys.

- `target` is the view a writer must be allowed on a row to update or delete it: a row it denies is **not found**, so a
  write never tells a writer about a row it can't see.
- `references` holds a rule set per column that holds another row's key (a foreign key), decided on the row as the
  write leaves it, whenever a create sets the column or an update changes it, unless the new value is null (a null
  points at no row). A reference is per column: one whose rules read other columns too (a composite foreign key) runs
  only when its own column changes, so such a key is named by the column that changes whenever any of its columns
  does, or each of its columns gets a reference of its own.
- `groups` partition the columns that aren't immutable: each is in exactly one group, so no column can change without
  its group's rules. A group's rules run when an update changes any of its columns.
- `create`, `update` and `delete` are the rule sets every write of that kind runs. `ops` are the named updates: each
  lists the groups it may change, and an update request names one. Op ids, `resource.create`, `resource.delete` and
  `resource.<op>`, are what a scope lists (section 7.1).
- `after` says what holds for the writer once the write is made, decided on the row it leaves before anything is
  written: it can still read the view `keepsVisible`, or it **may lose visibility** of the row, for the reason given (a
  hand-off: moving a document to a folder the writer can't see).
- `upsert` allows upserts, scoped by `scopedBy`: a key column with reference rules, checked before the gate looks for
  the row (below).

**Before and after.** The rules of an update that see the change (`update`, a plain group's `rules` and a
transition's) read the row as it is, and the operand `{"after": column}` reads the column's value as the update leaves
it. No other rule reads `after`. `leave` rules read the row as it is and `enter` rules the row as the update leaves it,
so a move is decided on both sides; references and `after` checks read the row as it is left, and `create` the new
row.

### 14.1 Checking

After a resource's views (section 3), its writes are checked, each error at the path given:

1. `target` is one of the resource's views (`/writes/target`).
2. Each reference, by column name: the column exists, then isn't a set (`/writes/references/<c>`).
3. Each group, by name: each column, in order, exists, then isn't immutable (key columns are), then isn't in a group
   before it (`.../columns/<i>`). Then, for a transition table: it has exactly one column (`.../columns`), a string,
   integer or boolean that isn't nullable (`.../columns/0`); and each transition, in order, has a `from` then a `to`
   of that type (`.../transitions/<i>/from`, `/to`), changes the value, and isn't listed before
   (`.../transitions/<i>`).
4. Every column that isn't immutable is in a group, in code-unit order (`/writes/groups`).
5. Each op, by name: its name isn't `create`, `delete` or `upsert`, then isn't a view's (`/writes/ops/<o>`); each of
   its groups, in order, exists (`.../groups/<i>`); its `keepsVisible`, if any, is a view (`.../after/keepsVisible`).
6. `create`'s `keepsVisible`, if any, is a view (`/writes/create/after/keepsVisible`); then no view is named `create` or
   `delete` (`/writes`).
7. `scopedBy` is a key column, then has reference rules (`/writes/upsert/scopedBy`).
8. The rule sets, walked in this order: references by column; groups by name (a group's `rules`, its transitions'
   rules in order, or `leave` then `enter`); then `create`'s rules, `update` and `delete`. Rule names are distinct
   within each set's deny rules, then within its allow rules; then each rule, deny rules before allow rules in each
   set, names what exists as section 3 says (an `after` operand outside the rules that see a change is an error at the
   operand, and its column must exist, at `/after`); then each rule type-checks.

**Write tiers.** A write loads the resource's tiers (section 5) and then, numbered on from them, the facts and
delegations that only write rules read, ordered as section 5 orders a resource's tiers. The view rules keep their tier
numbers, so a write decides a view exactly as a read does.

**Description.** `describePolicy` gives a resource with writes:

```text
WritesInfo = { "tiers": [Tier ...],
               "ops": { Name: { "columns": [Name ...], "views": [ViewId ...], "mayLoseVisibility"?: string } ... } }
```

`tiers` are only the tiers writes add. `ops` lists `create`, `delete`, then the named ops by name. An op whose `after`
is `mayLoseVisibility` has its reason there, so a reader of the description sees which writes may lose sight of a row and
why; the others have no such field. An op's `columns` are
those of its groups (by group name, each group's in order; none for `create` and `delete`), and its `views` the views
its decision may read: for `create`, its `keepsVisible`, then the views its rules and every reference's delegate to; for
`delete`, the target, then those of its rules; for a named op, the target and its `keepsVisible`, then those of `update`, of
its groups' rule sets and of the references of its columns. Delegations are listed per rule, deny rules first, in tier
order, each view once where it first appears.

### 14.2 Deciding a write

A write is decided as a read is (section 7.4), in normal mode, with each **check** a unit: a row, and a view or a rule
set. A rule set is decided as a view would be with its allow rules as allow rules and no boundary rules, and is in the
principal's scope when the write's op is. So an unknown rule resolves against the write as it does against a read: an
unknown allow rule doesn't hold and an unknown deny rule does. In a write, a `service` principal plays its subject's
allow rules wherever a read would play its boundary rules: in the rule sets, the target and `after` views, the views asked
for, and every delegation decided inside them. A service writing about a user so writes no more than that user may,
within its scope. An `unbounded-service` is allowed unless a deny rule holds, as in a read.

The checks of one row, in order:

1. `target`, the target view on the row as it is (update and delete). A row it denies, like a key with no row, is
   not found: nothing else is decided for it.
2. `create`, `update` or `delete`, the op's rule set (`update` on the change).
3. For an update, each group of the op that the update changes, by group name: `group:<g>` (its rules, on the
   change), `transition:<g>` (the transition from the value as it is to the new one, on the change; a pair the table
   doesn't list is denied without deciding anything, decidedBy `no-transition`, definite, tier 0, no rules), or
   `leave:<g>` (on the row as it is) then `enter:<g>` (on the row as it is left). A column **changes** when its new
   value differs from its value as it is (sets by their elements); setting a column to its value changes nothing.
4. `reference:<c>`, for each reference column, by name, that a create sets or an update changes, on the row as it is
   left, unless the new value is null.
5. `after:<v>`, the op's `keepsVisible` view, on the row as it is left (create and update).
6. `view:<v>`, each view asked for (below), in order, on the row as it is left.

Every check of a row is decided, so a forbidden write lists every check that denied it. The checks of a request are
decided as two evaluations of the resource with its write tiers: first the target of every row that exists, in the
order given; then, for every row that is new or a target, its checks and then its optional views, row by row. A write
loads no fact for a row it doesn't find. The load log (section 7.5) is part of conformance here too.

```text
WriteVerdict = { "resource", "key", "op": Name, "check": string, "decision": "deny",
                 "decidedBy": <as a Verdict's> | { "kind": "no-transition" },
                 "definite": boolean, "tier": integer, "rules": [RuleOutcome ...], "reasons": [string ...] }
```

A write verdict is the denied unit's verdict (section 8) with `op` (`create`, `delete` or the update's name) and
`check` in place of `view`.

### 14.3 Calls

`authorize(resource, request)` decides one write. The request is one of:

```text
{ "op": "create", "row": object, "views": [Name ...], "optional"?: [Name ...] }
{ "op": <update>, "key": Key, "patch": object, "views": [Name ...], "optional"?: [Name ...] }
{ "op": "delete", "key": Key }
{ "op": "upsert", "row": object, "onConflict": { "op": <update>, "patch": object },
  "views": [Name ...], "optional"?: [Name ...] }
```

`views` lists the views of the written row to return, each of which must allow it (a check, above), and may be empty;
`optional` views are reported as granted or not, as in section 7.3, and need a required view. It returns one of:

```text
{ "outcome": "approved", "approval": { "resource", "op": Name, "kind": "create" | "update" | "delete",
                                       "keys": [Key ...] } }
{ "outcome": "not-found" }
{ "outcome": "forbidden", "verdicts": [WriteVerdict ...] }
{ "outcome": "invalid", "column": Name, "message": string }
```

**Checking a request.** In this order: the resource exists and has writes, the request is an object, and `op` names
one of its ops (or `upsert` when it has upserts); the request has no field its op doesn't take (the first other, in
code-unit order); the views are valid (lists of the resource's view names, none twice, `optional` only with a
required view); then the row or key; then, for an update, the patch. Each of these is a `usage` error, except that a
value that can't be written gives `invalid`, naming its column (its message isn't specified): a new row is checked
whole, column by column in code-unit order (missing, or not of its type), then for a column it may not have (the first,
in code-unit order); a patch is checked column by column in code-unit order (not a column, not one the op's groups
hold, or not of its type). A key is checked as `read` checks one (section 7.3). An update or delete with a key to load
then needs the resource's `load` (else `usage`; `authorizeMany` with no keys needs none), and loads the row by key
(memoized), checking every column of it (else `loader`).
The row an update leaves is the row as it is with the patch's columns set.

**Upsert.** `onConflict` is checked right after the request's fields, before the views: it must be an object with no
field but `op` and `patch` (the first other, in code-unit order), and `onConflict.op` an op of the resource that is an
update (else `usage`); then the views, the row, and `onConflict.patch` as an update's patch. After the request is
checked, the gate decides `reference:<scopedBy>`
on the new row, under `create`: if it denies, the upsert is forbidden with that verdict, and whether the row exists is
never told. Then it loads the row by the new row's key. With no row, it decides the create; otherwise the update
`onConflict` names, with its patch, except that a row its target denies is forbidden with the target's verdict, not
not-found (the writer may ask about rows under that key, so there is nothing to hide). The approval names the op it
took.

`authorizeMany(resource, request)` decides one op over many rows: `{op, rows, views, optional?, mode}` for creates,
`{op, keys, patch, views, optional?, mode}` for an update, `{op, keys, mode}` for deletes; there is no upsert of many.
`mode` is required, checked after the request is an object: `all-or-nothing` gives not-found when any key has no row
it can target, else forbidden with every denied check (rows in order), else an approval of every row;
`permitted-only` approves the rows allowed, possibly none, with `deniedCount`, the rows not found or forbidden. A key
or new row's key given twice is `usage`, checked once every row or key is, and before the patch, so it wins over an
`invalid` patch, though not over an `invalid` row. Its `invalid` adds `index`, the row at fault in `rows`, or `null` for the
patch.

```text
{ "outcome": "approved", "approval": Approval, "deniedCount": integer } | { "outcome": "not-found" }
| { "outcome": "forbidden", "verdicts": [WriteVerdict ...] } | { "outcome": "invalid", "column", "message", "index" }
```

**An approval** is tied to the gate that made it, which holds the rows it decided on: the new row, or the row as it is
and the row the update leaves. Nothing is written until `apply`. How a binding ties an approval to its gate is its own;
a copy isn't one.

`apply(approval, applier)` checks the approval is one this gate made (else `usage`) and the applier is a function of
the host language (else `usage`), then spends the gate (section 7.5; a spent gate's `apply` is `usage`, so an approval
is applied at most once), then calls the applier once with:

```text
{ "kind": "create", "resource", "op", "rows": [ { "key": Key, "row": object } ... ] }
{ "kind": "update", "resource", "op", "rows": [ { "key": Key, "set": object, "before": object } ... ] }
{ "kind": "delete", "resource", "op", "rows": [ { "key": Key, "before": object } ... ] }
```

one entry per row approved, in order. `row` and `before` hold every column, as handed in or loaded; `set` holds only
the columns the update changes. `before` is there for a write conditioned on it (`UPDATE ... WHERE` the row is still as
decided). The applier writes the rows and returns a list with, per entry, the row as written (for a delete, as it
was), or null when it found the row changed or gone and wrote nothing. Anything else is an `apply` error: not a list,
a list of another length, an entry that isn't an object or null, or a row whose columns (all of them, in code-unit
order; other fields are ignored) aren't of their types or differ from the approved row's (the new row, the row the
update leaves, or for a delete the row as it was). A null gives `{"outcome": "conflict"}`. Otherwise `apply` returns
`{"outcome": "ok", "after": ...}`: for an approval of `authorize`, the written row as section 7.3 returns rows, with
the views asked for, or null when none was asked for (and for a delete); for one of `authorizeMany`, a list of them.
The rows returned come from what the gate decided on, never from the applier. An applier that throws fails `apply`
with its error, unchanged; the gate is spent either way.

**What an applier must do.** The gate checks what an applier returns, not what it wrote, so these are the applier's to
keep; the gate's behavior doesn't depend on them:

- A create only inserts. A create is decided on the new row alone (its key isn't loaded), so its key may hold a row
  the writer can't see; the applier returns null for a key that is taken and never updates that row (no upsert).
- An update's `set` may be empty: a patch of values the row already holds changes nothing, and is approved. The
  applier writes nothing for it, and returns the row as it is, or null when it is no longer as decided.
- A null means the rows before it may be written already. On `conflict` the app rolls back what the applier wrote (the
  transaction it runs in), so an `all-or-nothing` approval writes every row or none; a retry takes a new gate.

`unsafeRawWrite(resource, {reason}, write)` is for a write the gate doesn't decide, such as a migration. The resource
must be one of the policy's, its options only `{reason}` (section 7.3), the reason non-blank and `write` a function of
the host language with no arguments (else `usage`, in that order); then the gate is spent, a raw-write entry audited (section 7.6), and `write` called, its result
returned.

**Locking is the app's.** Between `authorize` and the applier, another request can change what was decided on: revoke
a membership, move the row. A gate can't prevent this; the app closes the gap by loading, in one transaction, the row
with a lock (`SELECT ... FOR UPDATE`) and the facts that could deny with a shared lock (`FOR SHARE`), then writing
before it commits. A gate memoizes rows (section 7.5), so a write decides on a row as the gate first loaded it: a
gate that will lock does its write's loads first, inside the transaction.

## Changelog

### 0.3

Breaking, so a 0.2 document must name 0.3:

- A walk remembers each key it was handed with every position it was handed at (section 7.7). A candidate whose key
  was handed before at the same position is still a `loader` error; one whose key was handed before only at other
  positions (a row whose order values changed between fetches) is skipped rather than failing the call. Unordered
  walks are unchanged, since their positions are keys. A batch's candidates are all checked before any is gated, and
  a repeated key fails the call before its batch is gated.

- A scope asks for every viewer fact it reads even after one has failed, and fails with the failure of the first
  failing fact in `facts` order once all have settled (section 12). In 0.2 a scope stopped at the first failure, so
  its load log differed by which fact failed.

- A read call's request, a walk's or count's options and an unsafe call's `{reason}` refuse a field the call doesn't
  take (`usage`, the first other in code-unit order), as a write request already did (section 7.3). `countVisible`
  refuses `optional`, which it read and decided but never returned.

Added: the gate's `loadConcurrency`, how many of a scope's viewer facts one call may have in flight at once, 1 by
default (sections 7, 7.5 and 12); the test vectors' paging calls may move rows between fetches (`moves`, section 11).

Stated since 0.2's release: within one call the audit sink's entries are written one at a time, and calls running at
the same time may write at the same time (section 7.6); a cursor is only meaningful for the resource, order and fetcher
of the walk that made it (section 7.7).

### 0.2

Breaking, so a 0.1 document must be rewritten for 0.2:

- `near` rules are **boundary** rules: the view key `near` is `boundary`, a verdict's `decidedBy` kind `near` is
  `boundary`, and `describePolicy` lists a view's `boundary` rules (sections 2, 7.4, 8).
- `after: {mustRead}` is `after: {keepsVisible}`, the pair of `mayLoseVisibility` (section 14).
- Every string is well-formed Unicode (section 2): a lone surrogate in a policy is a `shape` error, a value holding one
  isn't of type `string` (section 4), and a subject holding one is `usage`.
- A time stored finer than milliseconds is read as the floor of its epoch milliseconds (section 4), and a translator
  may bind a `timestamp` column or field to a time column, compared as that floor (section 13).

- A walk's cursor, `after` and a fetcher's `after` are positions: a key, and in an ordered page the order's columns
  (section 7.7). A fetcher is asked with `order` too, `[]` for its own order.

Added: `describePolicy` gives an op's `mayLoseVisibility` reason (section 14.1). A page may be ordered by key columns and
columns of its required views, each with a direction and, when nullable, where its nulls go, then by key; a `{keys}`
fetcher names positions, and the walk goes on from a position whose row is gone (section 7.7). A translator writes
ordered pages, ordering a time column by its millisecond (section 13), and the test vectors page in order (section 11).

Stated since 0.1's release, each as 0.1 implementations already behaved except the first: `unsafeRawWrite` and
`unsafeUncheckedAggregate` refuse a callback that isn't a function before spending the gate or auditing (section 14.3,
7.3); what an applier must do (section 14.3); a `load` is needed only when there is a key to load; `page` checks
`limit`, and `apply` and `unsafeRawWrite` their arguments, before awaiting the creation audit (section 7.6); upsert's
check order and a duplicate key's place in it (section 14.3); a fetcher's invalid row is a `row` error (section 7.7);
and references are per column (section 14).

### 0.1

First version: the policy language, checking, derivations, three-valued (Kleene) values in which an unknown never
grants and always denies, partial evaluation, the gate with tiered loading, settling and its load log, principals,
verdicts and explain mode, copies, code rules, audit, and the test vectors. Amended before release: row facts may
declare the relation they are read from, the gate never asks for a relational key that can match no row, and a gate
derives a request's scope (section 12), loads rows by key from what a query returned (`fromKeys`), and pages and
counts over a fetcher (section 7.7), with `unsafeUncheckedAggregate` audited. Amended again before release: a gate
decides on and returns a snapshot of each row (section 7.3), a principal has exactly its kind's fields (section 7.1),
`after` is checked as a key, a fetcher that hands back a key twice in a walk is a `loader` error, and a walk's cursors
are sealed by the app or explicitly `unsafePlain` (section 7.7), and a binding may take its language's own encodings of
values (section 4). Amended a third time before release: `countExact` is allowed only where the policy makes the scope
exact, and section 12 states what exactness assumes; `fromKeys` takes a mode, and a key with no row is a `not-found`
verdict; a fetcher may name its candidates by key alone (section 7.7); an implementation offers closing a scope over
its delegations (section 7.1); the order in which a leaf's widen reason is judged is stated (sections 5 and 12); the
test vectors page, count and aggregate (section 11); and section 13 specifies what SQL a translator writes. Amended a
fourth time before release: a resource may declare writes, decided through the gate as approvals an app's applier
carries out and the gate checks (section 14), with the `after` operand, `apply` errors (section 9) and a `raw-write`
audit entry (section 7.6); scopes list write ops (section 7.1); a gate that applies a write is spent, and a service's
standings are memoized apart for reads and writes (section 7.5); and the test vectors write (section 11).
