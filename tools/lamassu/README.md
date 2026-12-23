# lamassu

A [lamassu](https://en.wikipedia.org/wiki/Lamassu) is the winged, human-headed bull carved into the gates of Assyrian palaces to guard who passes. This one guards rows: an authorization gate every row goes through before your app sees it.

Authorization decides what a known caller may see or change (a user reading their team's documents, an agent acting for that user, a background job sending them a digest). A caller's own rows are easy. The hard part is everything else: a document shared with them from another org, data they reach through a parent org with thousands of sub-orgs, a share that expires on Friday, a list of fifty documents where three are hidden from them.

Ideally every row would pass the same check on its way into the app, whether it came from the ORM, a raw SQL query or a search index, so an endpoint that forgets to ask can't leak. The rules would be data a tool can read, so they can also produce the SQL that finds candidate rows, and a page of fifty rows would cost a few batched lookups instead of fifty. A fact that couldn't be loaded would hide a row, never show it.

`lamassu` is a library to do that. A policy names your resources, the views (groups of columns) a caller can ask for, and each view's allow and deny rules, in a small closed language that is plain data. A gate is created per request for one caller. It loads the facts the rules read in batches, in a fixed order, decides each row and view, and can explain why. The same rules give a Postgres `WHERE` fragment for finding candidates, and decide writes before they happen.

Every implementation follows one [specification](./ts/SPEC.md) (version 0.3) and passes the same [test vectors](./test-vectors/), so a policy decides the same way, and calls its loaders in the same order, in any language. The [interop e2e](../../e2e/lamassu-interop/) also compares the two implementations on generated policies and calls. Implementations agree when they share a specification version. Until 1.0, a minor version of the specification may change anything.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/lamassu/). For the problem in detail, each design decision and its reason, the leaks it can't close, and how it compares to other approaches, see [WHY-LAMASSU.md](./ts/WHY-LAMASSU.md).

## Projects

| Project | Status |
|---------|--------|
| [`ts`](./ts/) | Published to npm as [`lamassu`](https://www.npmjs.com/package/lamassu), with the specification |
| [`go`](./go/) | The Go implementation, with a rule builder, typed calls over Go structs and a test kit, in this repository only |
| [`test-vectors`](./test-vectors/) | The policies, worlds and expected decisions every implementation runs, in this repository only |
| [`random-policies`](./random-policies/) | Draws the random policies and worlds that tests compare implementations on, in this repository only |

A worked example on Postgres, with both pg and Drizzle, is the [documents demo](../../demos/lamassu-documents/).
