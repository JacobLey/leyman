---
description: lamassu, CASL, ZenStack, Postgres row-level security, Cedar, Cerbos and OpenFGA run through the same cases on Postgres every night
---

# Comparison

Every night, a [workflow](https://github.com/JacobLey/leyman/blob/main/.github/workflows/comparison-report.yml) runs lamassu and the authorization tools people reach for in a TypeScript app on Postgres through the same cases, and this page shows the latest report:

- [CASL](https://casl.js.org) (`@casl/ability`), which checks rules against objects the app hands it.
- [ZenStack](https://zenstack.dev) v3, an ORM whose policy plugin writes the rules into each query.
- Postgres's [row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), with the policy in the database.
- [Cedar](https://www.cedarpolicy.com) (`@cedar-policy/cedar-wasm`), a policy language evaluated in the process.
- [Cerbos](https://www.cerbos.dev), a policy decision point the app calls over HTTP.
- [OpenFGA](https://openfga.dev), a relationship store the app writes tuples to and asks.

Each one is [set up](https://github.com/JacobLey/leyman/tree/main/e2e/lamassu-comparison/src/libraries) the way that is fair to it, which the list below the table spells out: row-level security runs as a role that neither owns the tables nor has `BYPASSRLS`, ZenStack's model has a `post-update` rule for the row a write leaves, Cedar validates every request against a schema, and Cerbos enforces a schema that requires every attribute its policy reads. The policy is [the documents demo's](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents): orgs, workspaces, folders, documents and shares, with legal holds that hide a document from everyone. Each tool holds the rules the cases reach.

Only lamassu's results are tested, and none of its times: the rest are what each tool did in this run, at the version shown. Some tools have nothing to run for a case, because they leave that part to the app; their cell is a note saying so, in italics, rather than a result.

## Where lamassu loses

The last two rows are the cost of checking every row in the process, and lamassu loses both:

- **Queries per page.** lamassu loads the viewer's facts, then the page's candidates, then each row fact the rules read, in a query of its own. Row-level security and ZenStack put the whole policy in the page's one query.
- **Time to decide 50 rows.** A new lamassu gate and a `filter` of 50 rows take several times as long as building a CASL ability and calling `can` on each. lamassu does more per request (it loads facts through loaders in batches, and checks the columns of each row it is handed against the schema), and a request that only needs the check pays for all of it.

The search row is where the policy's place matters most. With the policy in row-level security, Postgres checks it before the search's `@@` match, because the match isn't [leakproof](https://www.postgresql.org/docs/current/rules-privileges.html), so it can't lead with the full-text index; the same predicate written into the query lets it. lamassu writes the predicate into the query, from the same rules the gate checks.

## What the report doesn't show

- The other tools do things lamassu doesn't: Cedar and Cerbos ship policy languages with their own tooling, Cerbos and OpenFGA run as services that many apps in many languages share, OpenFGA answers relationship questions across a whole graph, and ZenStack is a full ORM.
- Whether a tool can write the policy at all: each can write the rules the cases reach, as its adapter shows, so the report has no row for it.
- Every way to model the legal hold. The report shows two for CASL and Cedar, one that fails open when the hold isn't loaded and one that doesn't. OpenFGA's hold is a tuple, which reads as no hold when it isn't written; passed as the parameter of a [condition](https://openfga.dev/blog/conditional-tuples-announcement) instead, a check without it is an error.
- [Why lamassu](./why) covers what the cases can't, with the versions inspected.

To run the comparison yourself, from a checkout of the repository, with [Dagger](https://dagger.io):

```sh
dagger call --mod ./dagger comparison-report --commit=local export --path ./reports
```

It starts Postgres, OpenFGA and Cerbos, runs every package's comparison, and writes `reports/lamassu.json` with the others. In the devcontainer, `nx run @leyman/e2e-lamassu-comparison:comparison-report` runs the cases that need only Postgres and marks Cerbos and OpenFGA as not run. The comparison can't run in the browser, since it needs those services.

<LamassuComparison />
