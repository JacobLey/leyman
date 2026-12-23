# e2e-lamassu-comparison

Runs lamassu and the authorization tools it is compared to through the same cases on Postgres, OpenFGA and Cerbos, for the report on the docs site.

The tools are [CASL](https://casl.js.org) (`@casl/ability`), [ZenStack](https://zenstack.dev) v3 with its policy plugin, Postgres's [row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), [Cedar](https://www.cedarpolicy.com) (`@cedar-policy/cedar-wasm`), [Cerbos](https://www.cerbos.dev) (its PDP, through `@cerbos/http`) and [OpenFGA](https://openfga.dev) (its server, through `@openfga/sdk`). Each is set up the way that is fair to it, and the adapters are in [`src/libraries/`](./src/libraries/):

- **lamassu** runs [the demo's](../../demos/lamassu-documents) documents policy, with its data module on the pg driver and a gate per request.
- **Row-level security** runs as a role that has no `BYPASSRLS` and doesn't own the tables: a table's owner skips its policies, and apps often connect as one. Each persona's policy is lamassu's scope for them, written by the demo's translator with their facts as literals, which is RLS's best case.
- **ZenStack** runs a model of the demo's tables ([`src/zenstack/schema.zmodel`](./src/zenstack/schema.zmodel)), whose `@@allow` and `@@deny` rules hold the rules the cases reach, as the same role. A `post-update` rule checks the row a write leaves, as lamassu's `keepsVisible` does. `src/zenstack/schema.ts` is what ZenStack's generator makes of it, formatted: regenerate it with `nx run @leyman/e2e-lamassu-comparison:zenstack-generate`, and a test fails until it matches.
- **Cedar** validates every request against a schema, so an entity missing an attribute fails the request.
- **Cerbos** runs with `schema.enforcement: reject`, loading its policies from [`cerbos/`](./cerbos/) at startup, with a schema on the document resource that requires every attribute its policy reads.
- **OpenFGA** runs with an in-memory store and its default limits.

CASL, Cedar, Cerbos and OpenFGA decide on what the app hands them, so their adapters build those objects (rows with facts copied on, entities, resources, tuples) the way an app would.

The cases, in [`src/libraries/`](./src/libraries/) per tool and described in [`src/report.ts`](./src/report.ts):

- **A raw join hands over a hidden row's columns:** a raw SQL join returns a document ada sees with the title of one she can't. What reaches the caller. RLS and ZenStack, which return no row, also join a title she sees, which shows that it's the policy that left the row out.
- **A deny rule's fact isn't loaded:** a document under a legal hold, whose hold can't be loaded. For lamassu, the loader throws, leaves the key unanswered, or isn't given; for the others, the app hands over no hold, writes no hold tuple, or can't read the holds table. CASL and Cedar each run two ways to model the hold, since one fails open and the other doesn't.
- **More visible rows than one answer:** ada sees 1,500 documents. How each tool lists them all.
- **Full-text search under the policy:** three personas search the demo's bench dataset of 250,000 documents, newest 20 matches first. Times only. RLS and the same predicate in the query take turns to go first, so neither always finds the other's pages in memory.
- **A write that would hide the row from its writer:** dee sees a document through a share of its folder and files it in the folder above, which isn't shared with her. The demo's policy has no such write, so [`src/policy.ts`](./src/policy.ts) has the demo's read rules with writes of its own.
- **Queries per page** and **time to decide 50 rows:** where lamassu loses. It loads each row fact in a query of its own, where RLS and ZenStack put the policy in the page's one query, and CASL decides the same 50 rows in a fraction of the time.

The behavior cases run on a small dataset ([`src/seed.ts`](./src/seed.ts)) after the demo's `schema.sql`. The search and cost cases run on the demo's bench seed, with a body of random words and a full-text index added. Every run creates its own databases on the server `DATABASE_URL` points at, and drops them when it is done.

Tests only assert lamassu's own results, and none of its times: another tool's results are what the report shows, and one behaving differently, failing or slowing down is a result, which fails nothing. A case a tool has nothing to run for has a note instead, marked in the report as not run.

## Running the report

The report needs OpenFGA and Cerbos, which only its Dagger run starts, beside Postgres and Valkey. From a checkout of the repository, with Dagger:

```sh
dagger call --mod ./dagger comparison-report --commit=local export --path ./reports
```

This writes `reports/lamassu.json`, with the other packages' reports. A nightly workflow runs the same and publishes it. It never gates anything: it isn't part of `verify`, and doesn't run on pull requests or pushes.

In the devcontainer, `nx run @leyman/e2e-lamassu-comparison:comparison-report` writes `report/lamassu.json` with Postgres alone, and reports Cerbos and OpenFGA as not run. Given `OPENFGA_URL` and `CERBOS_URL` (with `OPENFGA_IMAGE` and `CERBOS_IMAGE` to name them), it runs them too, and fails at once if either doesn't answer. `COMPARISON_SCALE=small` runs the search and cost cases on the small dataset, in seconds, as the package's own test does: the nightly run is the one on the bench dataset, and fails when lamassu's search there returns a page that differs from the expected one.

Add a tool in [`src/libraries/`](./src/libraries/) and to `libraries` in [`src/report.ts`](./src/report.ts), and a case to `caseIds` in [`src/cases.ts`](./src/cases.ts), with its row in `src/report.ts`.

What the report doesn't cover is written by hand in [lamassu's WHY file](../../tools/lamassu/ts/WHY-LAMASSU.md), with the versions inspected.

It is not published.
