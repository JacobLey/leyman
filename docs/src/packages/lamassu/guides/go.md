---
description: The Go implementation of lamassu, not released yet. It follows the same specification and test vectors as the TypeScript package, and this page maps each TypeScript call to its Go counterpart.
---

# Go

::: warning Not released yet
The Go implementation lives in the [leyman repository](https://github.com/JacobLey/leyman/tree/main/tools/lamassu/go), as the module `github.com/JacobLey/leyman/tools/lamassu/go`, and has no tagged version. It will be released once it has seen real use, and its API may change before then.
:::

The Go module is written from the same [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md), version 0.3, and passes the same [test vectors](https://github.com/JacobLey/leyman/tree/main/tools/lamassu/test-vectors). An [interop test](https://github.com/JacobLey/leyman/tree/main/e2e/lamassu-interop) also compares the two on generated policies and calls. So a policy decides the same way, writes the same verdicts and calls its loaders in the same order in either language, and one policy document can be shared by services written in both. Everything the other guides say about the policy language, principals, scopes, pages, writes and verdicts holds in Go. Its [README](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/go/README.md) has the full API.

## An example

A policy is written in Go with a rule builder, or read from a JSON document. Typed calls bind your own structs to a resource and its views:

```go
owner := lamassu.Rule{Name: "owner", Condition: lamassu.Eq(lamassu.Col("owner"), lamassu.Subject())}

policy, err := lamassu.DefinePolicy(lamassu.BuildPolicy(lamassu.PolicyInput{
	Subject: "string",
	Resources: map[string]lamassu.ResourceInput{
		"document": {
			Key:       []string{"id"},
			Columns:   map[string]lamassu.ValueType{"id": "string", "owner": "string", "title": "string"},
			Immutable: []string{"owner"},
			Views: map[string]lamassu.ViewInput{
				"envelope": {Columns: []string{"id", "title"}, Allow: []lamassu.Rule{owner}},
			},
		},
	},
}), lamassu.CodeRules{})

type Document struct{ ID, Owner, Title string }
type DocumentKey struct{ ID string }
type Envelope struct{ ID, Title string }

// Bound once, at startup: a struct that doesn't fit the policy panics here
documents := lamassu.MustBind[Document, DocumentKey](policy, "document")
envelopes := lamassu.MustProject[Envelope](documents, "envelope")

gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
	Principal: lamassu.User{ID: "ada"}, Now: time.Now(), Sources: sources, Audit: audit,
})
visible, err := envelopes.Filter(ctx, gate, []Document{
	{ID: "d1", Owner: "ada", Title: "Roadmap"},
	{ID: "d2", Owner: "bob", Title: "Minutes"},
})
// visible.Visible: [{d1 Roadmap}], visible.DeniedCount: 1
```

## From TypeScript to Go

| TypeScript                                                                                                       | Go                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineSchema` and `buildPolicy`                                                                                 | `BuildPolicy(PolicyInput)`, which writes a document, then `DefinePolicy(document, CodeRules)`                                                                                            |
| `definePolicy(document, { code })`                                                                               | `DefinePolicy(document, code)`, or `ParsePolicy(jsonBytes, code)`                                                                                                                        |
| `$.col`, `$.fact`, `$.field`, `$.after`, `$.now`, `$.subject`, a bare literal                                    | `Col`, `Fact`, `FactField`, `After`, `Now`, `Subject`, `Literal(value)`                                                                                                                  |
| `$.eq` … `$.ge`, `$.in`, `$.intersects`, `$.isNull`, `$.is`, `$.and`, `$.or`, `$.not`, `$.constant`, `$.visible` | `Eq` … `Ge`, `In`, `Intersects`, `IsNull`, `Is`, `And`, `Or`, `Not`, `Constant`, `Visible`                                                                                               |
| `$.unsafeCode(name, declaration, fn)`                                                                            | `UnsafeCode(name)`, declared in the resource's `Code` and implemented in the `CodeRules` given to `DefinePolicy`                                                                         |
| `describePolicy(policy)`                                                                                         | `policy.Describe()`                                                                                                                                                                      |
| `closeScope(policy, ids)`                                                                                        | `CloseScope(policy, ids)`                                                                                                                                                                |
| `createGate(policy, options)`                                                                                    | `NewGate(ctx, policy, GateOptions{Principal, Now, Sources, Audit, LoadConcurrency})`, with `Now` a `time.Time`                                                                           |
| `{ kind: 'user', ... }` and the other principals                                                                 | `User`, `Delegated`, `Service`, `UnboundedService`                                                                                                                                       |
| `gate.filter`, `require`, `read`, `explain`, `fromCopies`, `unsafeBypass`                                        | `Gate.Filter`, `Require`, `Read`, `Explain`, `FromCopies`, `UnsafeBypass`, on `map[string]any` rows                                                                                      |
| `gate.fromKeys(..., { mode: 'filter' })`                                                                         | `Gate.FromKeys(ctx, resource, keys, views, KeysFilter)` (or `KeysRequire`)                                                                                                               |
| `gate.scope`, `page`, `countVisible`, `countExact`                                                               | `Gate.Scope`, `Page`, `CountVisible`, `CountExact`                                                                                                                                       |
| `cursor: { seal, open }`, `cursor: 'unsafePlain'`                                                                | `SealedCursors(seal, open)`, `UnsafePlainCursors()`; the zero `CursorMode` is a usage error                                                                                              |
| `gate.unsafeUncheckedAggregate`, `gate.unsafeRawWrite`                                                           | the functions `UnsafeUncheckedAggregate[T]` and `UnsafeRawWrite[T]`, given the gate                                                                                                      |
| `gate.authorize`, `authorizeMany`, `apply`                                                                       | `Gate.Authorize`, `AuthorizeMany`, `Apply`; typed `Create`, `Delete`, `Update` and `Upsert` over bound structs                                                                           |
| `createPostgresTranslator(policy, bindings)`                                                                     | `NewPostgresTranslator(policy, PostgresBindings)`, with `Where`, `Page` and `Count`                                                                                                      |
| a column bound `{ column, as: 'timestamptz' }`                                                                   | listed in `PostgresResource.Timestamptz`, or a record fact's field in `PostgresRelation.Timestamptz`                                                                                     |
| `lamassu/testing`                                                                                                | the `lamassutest` package: `CheckCandidates`, `CheckExactCount`, `CheckRelation`, `CompareWithReference`, `CheckImplies`, `CheckBoundaryCoversAllow`, `AccessReport`, `NewMemorySources` |
| error classes, `LamassuUsageError` and the rest                                                                  | `*lamassu.Error`, matched with `errors.Is` against `ErrShape`, `ErrMeaning`, `ErrUsage`, `ErrRow`, `ErrLoader`, `ErrDenied`, `ErrApply`                                                  |
| `SPEC_VERSION`                                                                                                   | `SpecVersion`                                                                                                                                                                            |

## Where Go differs

- Every call takes a `context.Context`. A load lasts as long as some call needs it: a call whose context ends leaves it to the others that share it, and when the last one leaves, the loader's context is canceled and the call returns once the loader has.
- A gate's calls may run in several goroutines at once. A load another call started is awaited rather than repeated, and so is a delegation's standing another call is deciding. The audit sink gets one call's entries in order, but two calls may call it at the same time, so it must be safe for concurrent use.
- A row fact's loader returns `[]Answer`, each an `Answer{Key, Value}`, in any order. A `Load` returns `[]map[string]any`, one per key in order, with a nil map for no row. Go has no `undefined`, so an `Answer` whose `Value` was never set is an answer of null.
- `LoadConcurrency` is `loadConcurrency`, with zero meaning the default, 1. At 1, loaders bound to one `pgx.Tx`, which runs a query at a time, are safe as long as the gate's calls aren't made at once: by the time a call returns, however it ends, its loaders are done with the transaction. A scope whose context ends doesn't start its remaining loads.
- An error from your own code inside a gate error stays reachable: when a cursor's `open` fails, the usage error wraps what it returned, so `errors.Is(err, context.Canceled)` and `errors.As` see it.
- Rows are `map[string]any`, or your structs through the typed layer: `Bind` ties a row struct and a key struct to a resource, `Project` a struct to a set of required views, and `OpOf` a patch struct to an update op. Optional views have no typed form, so they use the untyped calls.
- Go can't type a string literal, so a resource, view, op or column name that doesn't fit fails when it is bound, at startup with the `Must` variants, rather than at compile time.
- The rule builder writes a document, which `DefinePolicy` checks. A literal is wrapped in `Literal`, and a code rule is declared in the resource and implemented separately, where TypeScript's `unsafeCode` takes all three.
- Integers are `int64`, and one beyond 2^53 fails the call that hands it in. A `time.Time` finer than a millisecond reads as the millisecond it falls in, as a `timestamptz` compares. A nil slice is null for a set that may be null, as pgx leaves one it scans NULL into, and empty for one that may not. pgx's `pgtype` values and pointers aren't read: scan a uuid into a `string`, and a numeric holding an integer into an `int64`. A `timestamptz` of `infinity` is one of them, so write "no end" as NULL or a date far away.
- There is no `unchecked` marker. A principal can't carry a field its kind doesn't have, since each kind is its own struct.
- The test kit's checks take a `context.Context` and return a `*lamassutest.CheckError` rather than throwing.
