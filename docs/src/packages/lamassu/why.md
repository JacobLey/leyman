---
# @manual-start frontmatter
description: The problem lamassu solves, each design decision and its reason, the leaks it names but can't close, what it deliberately leaves out, and how it compares to other approaches.
# @manual-end frontmatter
---

<!-- @generated-signature v1:25bec8f6c3a1ab6035eb4186711e36f5 Generated from tools/lamassu/ts/WHY-LAMASSU.md by docs/scripts/populate-docs.mjs (nx run @leyman/docs:populate-docs). Edit tools/lamassu/ts/WHY-LAMASSU.md instead, and the description only here. -->

# Why lamassu?

## The problem

Take an app where orgs own workspaces, workspaces hold folders, and folders hold documents. A user can see a document when they belong to its workspace, when they're an admin of its org or of any org above it, or when it was shared with them, maybe by someone in another org and maybe only until Friday. An agent acting for that user can see what the user can, but only within what it was granted. A support engineer can look at the documents of the user they're helping, and nothing else.

None of those rules is hard to write on its own. The trouble is where and how they usually run.

### The check lives in the handler

Most apps check permissions in each endpoint: load the document, then ask whether this user may see it. Every new endpoint, export, webhook and background job has to remember to ask. The one that forgets leaks, and nothing in the code shows that it forgot. Putting the check in the ORM (a Prisma extension, a ZenStack policy) covers every query the ORM builds. A report or a search that needs raw SQL has to step outside it (ZenStack v3 refuses raw SQL through its policy client, so such a query runs on the plain client), and then nothing checks it.

### Rules as code are opaque

When a rule is a function (`canView(user, doc)`), nothing can look inside it. A tool can't list which facts it reads, so nothing can load them ahead: a page of fifty documents runs fifty share lookups, or, behind a batching loader, as many rounds as the slowest path through the function happens to take. It can't turn the rule into the SQL that finds candidate rows, so the list query is a second copy of the rule that drifts from the first. It can't say why a row was hidden, so a user asking "why can't I see this?" is a debugging session. And it can't tell whether the rule still holds on a copy of the row in a search index.

### Lists are where it gets hard

Checking one row is easy. A list of the fifty most recent documents a user can see is not: the database doesn't know the rules, so the app either fetches too much and filters (short or empty pages), or writes the rules again in SQL (the drift above). Services built for this (Zanzibar-style relationship stores) answer "which documents can this user see?" with a list of ids that has no order, so "the fifty most recent" still needs the app's database.

## What lamassu does

A policy describes each resource (its columns, its key, which columns never change), the **views** a caller can ask for (groups of columns, such as a document's `envelope`, `body` and `internalNotes`), and each view's rules. Rules are written in a small closed language: comparisons and set membership over the row's columns, the caller's facts, facts about the row, and the request's time, combined with `and`, `or` and `not`, plus `visible`, which reads another resource's decision ("can see this attachment if you can see its document's body"). A policy is plain data, written with a typed builder or imported from JSON, and both make the same document.

For each request the app creates a gate for one principal, with the sources that load facts. Every row goes through it. `filter` drops what the caller may not see and is meant for lists, `require` throws when anything is denied and is meant for "I expect all of these", and `read` loads one row by key and treats denied the same as missing. Each returns only the views that were granted, and an optional view is either granted with its value or marked as not granted, never a silent `null`.

Because the language is closed, the gate can work out what each rule needs before it runs:

- which facts it reads, so it loads each fact once for every row still undecided, in a fixed order of tiers;
- which rows it can't match, so it doesn't load their facts at all;
- the SQL it corresponds to, so the same rules give a `WHERE` fragment for finding candidates;
- whether it can be trusted on a copy of the row.

## Design decisions

**Check rows where they become values, not where the query is built.** Data from the database is unchecked until it passes the gate, so the check doesn't depend on which query produced it. Rows from a raw query go through `fromKeys`, which reads only their key and reloads each row through the resource's own loader. Trusting the other columns would let a join put one document's body on another document's row, and the gate would approve the second and hand out the first (which is what `filter` would do if handed such rows, so raw rows never go to `filter`). A bad raw query is then slow, never a leak.

**Rules can't do I/O.** A rule declares the facts it reads, and the app's loaders fetch them in batches. Rules have no clock either: `now` is fixed per gate. So the cost of deciding a page is a number of loader calls you can count (at most one per tier, never one per row), and the same inputs always give the same decision. Libraries in the line of Meta's privacy rules let a rule run any query, which is flexible but leaves the cost of a page unbounded and dependent on the data.

**Deny always wins, and order doesn't matter.** A row is visible when no deny rule holds and some allow rule does. The order rules are written in only affects how early the gate can stop.

**Unknown fails closed.** Values are three-valued, as in SQL: a comparison with `null` is unknown, and so is a fact whose source wasn't given. An unknown allow rule doesn't grant, and an unknown deny rule denies. A gate refuses to start without a source for any fact a deny rule reads, and the verdict for a row denied by something unknown says what was unknown. Because a SQL `WHERE` drops unknown rows the same way, rules translate to SQL unchanged.

**The unit of permission is a view, not a row.** Seeing that a document exists, reading its body and reading its internal notes are different rights, and a policy says so. The types follow: a required view's columns are plain fields, and an optional view is a value you have to check before reading.

**The SQL scope is a superset and only affects speed.** To turn a rule into SQL, the gate pushes negations down to the leaves and replaces any leaf SQL can't express with `TRUE`. That can only widen the result, so the query finds every row the gate could allow and maybe some it won't. The gate still decides every row. A scope that is too wide is slow, and one that is too narrow loses rows, which is a bug but never a leak. One property test against a real database checks the translator for every policy, instead of a test for each hand-written query.

**Pages are walked, not trusted.** `page` asks the app's fetcher for candidates after a cursor, gates them, and fetches again until it has enough visible rows or reaches `maxFetches`, which is required. So a page can come back short, and the cursor still moves forward. Pages can be ordered by the key or by columns of the views the caller requires, with the key as the tiebreak. A cursor names the last row looked at, which may be one the caller can't see, so cursors are sealed with the app's own key unless the app opts out with `unsafePlain`.

**Principals say who is asking and for whom.** A user acts for themselves. A delegated principal (an agent acting for a user) gets the user's rights narrowed to a scope at every step, including through `visible`, so an agent can never see what its user can't. A service acting about a user uses each view's `boundary` rules for that user, which are wider than the user's own rights but still bounded, and deny rules still apply. A service acting for no one must give a reason and is audited.

**Writes use the same rules.** Every update is a named operation (edit, move, share) that declares the columns it may change, so a request can't set a column the operation doesn't own. Update rules see the row before and after. Moves check leaving the old place and entering the new one. Each operation says whether the writer must still see the row afterwards (`keepsVisible`) or may lose it (`mayLoseVisibility`, with a reason), so handing a document to another team is allowed on purpose and not by accident. `authorize` returns an approval holding exactly the change that was checked, and the app applies it with its own client inside its own transaction.

**Bypasses exist, and they're loud.** A break-glass read or a service auditing its own data needs to skip the rules. `unsafeBypass`, `unsafeRawWrite` and `unsafeUncheckedAggregate` take a reason, go to the audit sink, and are named so a lint rule or a code review can find them.

**One specification, several languages.** The TypeScript and Go implementations are each written natively (Go doesn't run TypeScript or the other way around), and both follow the [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md) and pass the same test vectors, which check decisions, verdicts, errors and the exact order of loader calls. A policy written in one language decides the same way in the other.

## What it can't hide

Some leaks come from the shape of the data, not the rules, and lamassu names them rather than pretending otherwise:

- **Counts.** "41 documents" next to a list of 40 shows that a hidden document exists. `countVisible` counts only rows that pass the gate. `countExact` hands the scope to the app's own `COUNT(*)`, and is only allowed where the policy makes that scope exact for every principal of the caller's kind. Any other aggregate goes through `unsafeUncheckedAggregate`, which is audited.
- **Short pages.** A page with fewer rows than asked for, and a cursor that keeps going, shows that rows were skipped. That is the price of never returning a row the caller can't see.
- **Copies.** A search index or cache holds rows that may be stale. `fromCopies` allows from a copy only when every rule involved reads columns that never change, and sends the rest back to be checked against the owner by key.
- **Timing.** Deciding a row that needs more facts takes longer. lamassu doesn't try to hide that.

## Compared to other approaches

| Approach                                  | Examples                                                                                                    | Where it falls short for this                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rules compiled into the ORM's query       | Prisma extensions, [ZenStack](https://zenstack.dev/), [CASL with `@casl/prisma`](https://casl.js.org/)      | Queries the ORM doesn't build go around it: ZenStack v3 refuses raw SQL through its policy client, so a raw report or search runs unchecked on the plain client. Some rules can't be expressed as a query filter.                                                                                                                                                                                                                                                  |
| Rules as code with I/O, in the Meta style | [ent-framework](https://docs.ent-framework.net/), [Expo's entity framework](https://github.com/expo/entity) | Both batch the loads that rules make at the same time, but how many rounds a page takes depends on what each rule queries, and is known only by running it. A rule can't be turned into SQL, so the query for a list is written apart from it.                                                                                                                                                                                                                     |
| Relationship services (Zanzibar)          | [SpiceDB](https://authzed.com/docs/spicedb/concepts/consistency), [OpenFGA](https://openfga.dev/)           | Every relationship is written to the service as well as the app's database (the dual write). Listing what a user can see returns ids with no order. OpenFGA's `ListObjects` returns at most 1000 results within 3 seconds by default ([configuration](https://openfga.dev/docs/getting-started/setup-openfga/configuration)).                                                                                                                                      |
| Policy engines                            | [Cedar](https://www.cedarpolicy.com/), OPA, Cerbos                                                          | They decide what they're handed, so loading the facts (batched, for a page of rows) is still the app's job. In Cedar a policy that errors is skipped ([authorization](https://docs.cedarpolicy.com/auth/authorization.html): "if a policy's evaluation returns `error`, the policy does not factor into the authorization response"), so a `forbid` reading a missing attribute doesn't deny unless the request was validated against a schema first.              |
| Postgres row-level security               | `CREATE POLICY`                                                                                             | It does cover raw SQL and every other client, as long as they connect as a role that doesn't bypass it. Policies are per command and role, and a session setting decides who is asking. A condition in your own query can't use an index before the policy runs unless its operator is leakproof, which full-text search, `LIKE` and `jsonb` containment aren't ([Postgres bug #18941](https://www.postgresql.org/message-id/2692148.1748637435%40sss.pgh.pa.us)). |

Each of these is a good tool for what it was built for. lamassu takes a narrower position: the vendor writes the rules, the facts live in the app's own database, and every row is checked in the app.

## Non-goals

- Policies written by tenants, in the style of cloud IAM. The app's developers write the rules. Tenants can still define roles out of the permissions the app offers, and those roles reach the rules as facts.
- A central authorization service, or storing relationships anywhere but the app's database.
- Passing identity or decisions between services. Another service asks the service that owns the data.
- How an agent gets its grant, or which operations need a human. lamassu enforces the grant it's given.
- Rules that search a graph without a bound. A hierarchy (an org's ancestors, a folder's parents) is a fact a loader computes, usually from a closure table.
- "Everyone except Bob" rules written by users.
