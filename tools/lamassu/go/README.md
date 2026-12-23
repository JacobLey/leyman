# lamassu-go

Go implementation of lamassu, an authorization gate that checks every row before your app sees it, written from its specification and tested against the shared test vectors.

Most apps check permissions in the handler: load the document, then ask whether this user may see it. Every new endpoint, export or background job has to remember to ask, and the one that forgets leaks. Rules written as code are also hard to inspect, since nothing can list which facts they read, batch the lookups for a page of rows, or say why a row was hidden.

Ideally every row would pass one gate on its way out, the rules would be data a tool can read, and a page of fifty rows would cost a handful of batched lookups rather than fifty.

This module is that gate for Go. A policy names resources, their columns, the views (sets of columns) a caller can ask for, and each view's allow and deny rules, in a small closed language that is plain data. A gate is created per request for one principal, and every row goes through it: `Filter` drops what the principal may not see, `Require` fails, `Read` loads by key, and `Explain` says why. Facts are loaded in a fixed order, batched across rows, and only for rows whose rules still need them. Writes are decided before they happen, then applied by your own code, with what it wrote checked against what was approved.

It is the Go side of [lamassu](https://www.npmjs.com/package/lamassu). Both implementations follow one [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md), version 0.3 (exported as `SpecVersion`), and pass the same [test vectors](https://github.com/JacobLey/leyman/tree/main/tools/lamassu/test-vectors), so a policy decides the same way, and calls its loaders in the same order, in either language. The TypeScript [README](https://www.npmjs.com/package/lamassu) explains the policy language, principals and verdicts at length, and all of it holds here.

Don't use it for rules that need unbounded recursion or a graph search: hierarchies are facts your loaders compute. The module isn't released yet.

## Contents

- [Example](#example)
- [Usage](#usage)
  - [Writing a policy](#writing-a-policy)
  - [Policies and gates](#policies-and-gates)
  - [Typed calls](#typed-calls)
  - [Scopes](#scopes)
  - [Pages, counts and cursors](#pages-counts-and-cursors)
  - [Writes](#writes)
  - [Test kit](#test-kit)
- [Differences from the TypeScript implementation](#differences-from-the-typescript-implementation)
- [Development](#development)

## Example

A policy is written in Go with the rule builder. This one lets a note's owner see its card (its id and title) and retitle it:

```go
owner := lamassu.Rule{Name: "owner", Condition: lamassu.Eq(lamassu.Col("owner"), lamassu.Subject())}
onlyOwner := lamassu.RuleSetInput{Allow: []lamassu.Rule{owner}}

policy, err := lamassu.DefinePolicy(lamassu.BuildPolicy(lamassu.PolicyInput{
	Subject: "string",
	Resources: map[string]lamassu.ResourceInput{
		"note": {
			Key:       []string{"id"},
			Columns:   map[string]lamassu.ValueType{"id": "string", "owner": "string", "title": "string", "body": "string?"},
			Immutable: []string{"owner"},
			Views: map[string]lamassu.ViewInput{
				"card": {Columns: []string{"id", "title"}, Allow: []lamassu.Rule{owner}},
			},
			Writes: &lamassu.WritesInput{
				Target: "card",
				Groups: map[string]lamassu.Group{
					"text": lamassu.RuleGroup{Columns: []string{"title", "body"}, Rules: onlyOwner},
				},
				Create: lamassu.CreateInput{Rules: onlyOwner, After: lamassu.KeepsVisible("card")},
				Update: lamassu.RuleSetInput{Allow: []lamassu.Rule{{Name: "anyone", Condition: lamassu.Constant(true)}}},
				Delete: onlyOwner,
				Ops:    map[string]lamassu.OpInput{"retitle": {Groups: []string{"text"}, After: lamassu.KeepsVisible("card")}},
			},
		},
	},
}), lamassu.CodeRules{})

type Note struct {
	ID    string
	Owner string
	Title string
	Body  *string // body is nullable: "string?"
}
type NoteKey struct{ ID string }
type NoteCard struct{ ID, Title string } // the card view's columns
type Retitle struct{ Title lamassu.Field[string] }

// Bound once, at startup: a struct that doesn't fit the policy panics here
notes := lamassu.MustBind[Note, NoteKey](policy, "note")
cards := lamassu.MustProject[NoteCard](notes, "card")
retitle := lamassu.MustOp[Retitle](notes, "retitle")

gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
	Principal: lamassu.User{ID: "ada"}, Now: time.Now(), Sources: sources, Audit: audit,
})
visible, err := cards.Filter(ctx, gate, []Note{
	{ID: "n1", Owner: "ada", Title: "Groceries"},
	{ID: "n2", Owner: "bob", Title: "Taxes"},
})
fmt.Println(visible.Visible, visible.DeniedCount) // [{n1 Groceries}] 1

// A write spends its gate, so it gets one of its own
gate, err = lamassu.NewGate(ctx, policy, options)
authorization, err := lamassu.Update(ctx, gate, retitle, cards, NoteKey{ID: "n1"},
	Retitle{Title: lamassu.To("Shopping")})
written, err := authorization.Apply(ctx, gate, func(ctx context.Context, write lamassu.TypedWrite[Note]) ([]*Note, error) {
	// UPDATE note SET title = $1 WHERE id = $2 AND title = $3, from write.Rows[0].Before
	row := *write.Rows[0].Before
	row.Title = "Shopping"
	return []*Note{&row}, nil
})
fmt.Println(written.Outcome, written.After) // ok [{n1 Shopping}]
```

The whole program, with its policy and loader, is [`Example_typed`](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/go/example_test.go), which runs with the tests. [`example_maps_test.go`](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/go/example_maps_test.go) has shorter ones on `map[string]any` rows: filtering them, a scope as SQL, and a page.

## Usage

### Writing a policy

The rule builder writes a policy in Go, next to the code rules it names. `BuildPolicy` turns a `PolicyInput` into the plain policy document that `DefinePolicy` checks, and its parts follow the document one for one: a `ResourceInput` has the resource's key, columns, facts, code rule declarations, views and writes, and a `Rule` has a name, a `Condition` and an optional reason. Conditions (`Eq`, `In`, `Intersects`, `IsNull`, `And`, `Or`, `Not`, `Constant`, `Visible`, `UnsafeCode`) and operands (`Col`, `After`, `Fact`, `FactField`, `Now`, `Subject`, `Literal`) are different types, so `Eq(Col("owner"), Subject())` compiles and a column where a condition belongs doesn't. A field group is a `RuleGroup`, a `MoveGroup` (leave and enter rules) or a `TransitionGroup[T]` over a string, integer or boolean column, and what holds after a write is `KeepsVisible("view")` or `MayLoseVisibility("why")`.

The builder doesn't check names or types: `DefinePolicy` does, as it does for any document, and fails on a column that doesn't exist or a comparison of a string with a timestamp. A field left out writes an empty list, or null where something is required, so a forgotten condition fails there too rather than meaning something. Two zero values do mean something, and are worth a second look: a rule set left out (a resource's `Update` or `Delete`) has no allow rule, so it allows nothing, and a transition's `From` or `To` left out is the zero value, so `Transition[bool]{To: true}` is the change from false to true.

A policy can also be a JSON document, shared with the TypeScript implementation or kept beside the code:

```go
//go:embed policy.json
var policyJSON []byte

policy, err := lamassu.ParsePolicy(policyJSON, codeRules)
```

The builder's documents are the same plain data, so `json.Marshal(lamassu.BuildPolicy(input))` writes one out.

### Policies and gates

`ParsePolicy` reads a policy document from JSON, and `DefinePolicy` takes one built or already decoded. Either checks the whole document and fails with a `*lamassu.Error` of kind `KindShape` or `KindMeaning` naming the JSON pointer at fault. Code rules are Go functions, passed by resource and name as `CodeRules`. A policy never changes, so share it. `Describe` says what the analyzer derived from it, and `KeyColumns`, `ViewerFact` and `RowFact` read back what it declares, as copies.

A gate is made per request with `NewGate`, for one principal (`User`, `Delegated` for an agent acting for a user within a scope, `Service` for a service acting about a user, or `UnboundedService`, which is audited), the time (a `time.Time`, required: a zero `Now` is refused rather than read as 1970), the sources and an audit sink. The sink gets one call's entries one at a time, in order, but calls running at the same time, on one gate or several, may call it at the same time, so it must be safe for concurrent use, as an `http.Handler` must. A gate refuses to start without a source for any fact a deny rule reads. `Sources` holds a loader for each viewer fact (a fact about the principal, such as their teams), and for each resource a `Load` that finds rows by key and a loader for each row fact. Both take a batch of keys. A `Load` returns a row for each, in order, or nil where there is none. A row fact's loader returns an `Answer` for each, in any order, naming the key it is for: a query's rows come back in an order of their own, and a value matched by its place could be read as another row's. A key left out, answered twice or never asked for fails the load, so a query that finds nothing for a key still has to answer it, with an empty set, `false` or nil. Every answer is checked against the policy's types.

A delegated or service principal's `Scope` is used as given: a view in it whose rules delegate to a view outside it sees less than the view alone would suggest. `CloseScope(policy, ids)` returns the ids listed followed by every view they reach through `visible`, each once, in the order first reached (a write op reaches the views `Describe` lists for it), so the app can grant a view in full and still see in its own code what it granted. An id that isn't a view or write op of the policy is a usage error.

A gate keeps every fact and row it loads until it is dropped, so its memory grows with every key it is asked about: a job that walks a whole table makes a gate per chunk, not one for the walk. A load is shared: a call that needs a fact or row another call is loading waits for that load. It lasts as long as some call needs it: a call whose context ends leaves it to the others, and when the last one leaves, the loader's context is canceled, the call returns once the loader has, and a later call asks again. So a loader must return when its context is done, as a pgx query does. The loader's context has the values of the call that started it, but not its deadline, which is the call's own.

A call runs one loader at a time unless `LoadConcurrency` lets it have more of a scope's viewer facts in flight at once (zero means 1, and a negative value is a usage error), so loaders bound to one `pgx.Tx`, which runs a query at a time, are safe as long as the gate's calls aren't made at once: when a call returns, however it ends, none of its loaders is still using the transaction, and it can be rolled back. Loaders backed by a pool may raise it to at most the pool's size, which helps when each round trip is slow. A delegation's standing that another call is deciding is awaited too, so its code rules run, and are audited, once, by the call that ran them; if that call fails, it memoizes nothing, and a call waiting on it decides the standing itself.

The gate's calls take rows as `map[string]any`, with the values of JSON's data model, any Go integer, any type of kind string for a string, a `time.Time` for a timestamp and any slice or array for a set. A nil slice is null where the set may be null, since that is what scanning a NULL array into a `[]string` leaves, and the empty set where it may not. A string must be valid UTF-8, since one that isn't could read as another string in another language, and a `time.Time` finer than a millisecond reads as the millisecond it falls in (its floor, so 0.1 ms before 1970 is -1), which is how a database's `timestamptz` compares too. `ParsePolicy` reads a lone surrogate escape (`"\ud800"`) as the string it is rather than as U+FFFD, so a policy holding one fails as a shape error. Rows come back as handed in, each value a copy of its own type, so a `[]string` set stays a `[]string`. The pgx driver's `pgtype` values aren't among them, nor are pointers, and a row holding one fails its call: scan a uuid into a `string` and a numeric that holds an integer into an `int64` before rows reach the gate. An `infinity` in a `timestamptz` column is such a value too (`pgx.RowToMap` reads it as a `pgtype.InfinityModifier`), since no number of milliseconds stands for it: write "no end" as NULL, or as a date far away.

The gate's own errors are `*lamassu.Error`, matched with `errors.Is` against `ErrShape`, `ErrMeaning`, `ErrUsage`, `ErrRow`, `ErrLoader`, `ErrDenied` and `ErrApply`; a denied `Require` carries the verdict of each row it denied. A verdict's words are typed strings with a constant for each (`DecisionAllow`, `OutcomeUnknown`, `RuleDeny`, `DecidedByNoAllow`), as are a scope's ops and terms (`FilterEq`, `TermColumn`) and a write's kind (`WriteUpdate`); the built-in ops are `OpCreate`, `OpDelete` and `OpUpsert`. An error your own code returns (a loader's, a fetcher's, an applier's, a cursor's seal or the audit sink's) comes back unchanged, for `errors.Is` and `errors.As` against your own, and a call whose context ends while it waits returns an error wrapping `ctx.Err()`. A cursor's open is the one exception: the specification makes an `After` it fails on a usage error, but that error's `Cause` is yours, so `errors.Is` and `errors.As` still find it.

### Typed calls

`Bind` ties a row struct and a key struct to a resource, `Project` ties a struct to a set of the resource's required views, and `OpOf` ties a patch struct to one of its update ops. The calls on them (`Read`, `Filter`, `Require`, `FromKeys`, `Page`, `CountVisible` and `Create` on a projection, `Delete` on a table, and the functions `Update` and `Upsert`) take and return those structs, and make the untyped calls underneath. `Update` and `Upsert` are functions only because a Go method can't add the patch's type parameter.

A column maps to an exported field by a `lamassu:"column"` tag, or else by name ignoring case, as `encoding/json` matches (`ID` holds `id`, `FolderID` holds `folderId`). Unexported fields and fields tagged `lamassu:"-"` are skipped. A string column is held by a field of kind string, a boolean by `bool`, an integer by `int64`, a timestamp by a `time.Time` or an `int64` of milliseconds, a set by a `[]string` or `[]int64`, and a nullable column by a pointer to one of those. A patch's fields are `lamassu.Field[T]`: `lamassu.To(value)` sets its column, and the zero `Field` leaves the column as it is.

Binding fails on a field it can't place on a column, on a field whose type can't hold its column, on two fields for one column, on a field that matches two columns differing only in case, and, for a row or key struct, on a column with no field. The `Must` variants panic instead, so bindings in package-level variables fail when the program starts. Structs are encoded into fresh rows and decoded into fresh structs, so no slice is shared with the gate.

The typed calls ask for required views only. For optional views, use the untyped calls.

### Scopes

`Gate.Scope` returns a `Scope`, SPEC.md's filter for the rows a request may see, as plain data with its fields exported, so an app can write its own translator. It is always a superset of what the gate allows, and says where it had to widen and whether it is exact. `NewPostgresTranslator` turns one into SQL for tables you bind to the policy's resources and relations, and expects a scope from `Gate.Scope` for the same policy: a filter whose shape doesn't match its op (a `not` without its part, a `related` without its `where`) is a usage error naming it. A scope only narrows the candidates: the gate still decides every row it returns.

A `timestamp` is epoch milliseconds, so a column of them can be a `bigint`. A `timestamptz` column holds microseconds, and the gate reads one (the `time.Time` pgx scans it into) as the floor of its milliseconds. List such a column in its `PostgresResource.Timestamptz`, or a record fact's field in its `PostgresRelation.Timestamptz`, and the translator compares it as that floor. A comparison rewrites the other side, never the column: `expires_at > m` becomes `expires_at >= to_timestamp($1 / 1000.0)` with `m + 1` sent as `$1`, so an index on `expires_at` still serves. A key column can't be bound so, since keys are matched with `=`; where a time column is matched with another table's key, as a fact's key or a `visible` via, it is matched as `floor(extract(epoch FROM expires_at) * 1000)`.

`Page` reads candidate rows in a page's `Order` and then by key, after the position of the last row of the page before, so a fetcher can hand it a `CandidateRequest`'s fields as they come. It says `NULLS FIRST` or `NULLS LAST` for every nullable column, and starts after a position with a row comparison, `(title, id) > ($1, $2)`, when every column goes one way and none is nullable, column by column otherwise; an index on the order's columns and then the key serves it. A page ordered by a `timestamptz` column orders by its millisecond, `date_trunc('milliseconds', created_at, 'UTC')`, since a cursor holds milliseconds and rows within one would otherwise come in another order than their cursors. A plain index on `created_at` can't serve that order, but an index on the expression can: `CREATE INDEX ON documents (date_trunc('milliseconds', created_at, 'UTC') DESC, id)` for newest first.

### Pages, counts and cursors

`Gate.Page` lists rows a page at a time. Your `Fetcher` gets the position to start after, a limit, the scope and the page's order, and returns candidate rows in that order (`RowCandidates`), or the positions of rows a query the gate has no say over returned (`KeyCandidates`), which it loads by key through `Load`. The gate decides each candidate, so a fetcher that returns too much is slow, not leaky. A walk remembers each key it was handed with every position it was handed at: a key again at a position it had is a fetcher that didn't advance, a `KindLoader` error before anything of its batch is gated, and a key again only at other positions is a row whose order values changed between fetches, which is skipped (not gated or returned again), while the walk still goes on from its new position. `Gate.CountVisible` walks the same way with no limit, counting what the gate allows to the end, or until `MaxFetches` run out, when its next cursor continues the count; `Gate.CountExact` hands an exact scope to your count query, and `UnsafeUncheckedAggregate` runs an aggregate the gate can't check row by row, after writing its reason to the audit sink.

A page's next cursor names the last candidate looked at, which may be a row the principal can't see, so every walk says how its cursors cross. `SealedCursors(seal, open)` takes two functions of yours that seal a position into a string with your own secret and open it again, and `UnsafePlainCursors()` hands out plain positions, for callers that are your own code. The zero `CursorMode` is a usage error, so the choice is always made.

Most lists aren't in key order: newest first, or by title. `PageOptions.Order` is a list of `PageOrder{Column, Direction, Nulls}`, and the key follows it, ascending, so no two rows tie (`[]PageOrder{{Column: "id", Direction: Desc}}` pages by descending key). A column must be a key column or one a required view shows, since ordering by a column the principal can't read would show its values through the order of the rows it can see, and it can't be a set. `Nulls` (`NullsFirst` or `NullsLast`) is required for a nullable column and refused for one that is never null, because Postgres's default differs by direction. A position is then the key's columns and the order's, so a cursor goes on from where the last candidate sorted even when that row has since been deleted: a `KeyCandidates` entry carries the order columns too, and the gate reads its position from there, never from the row it loads. A plain cursor shows those order values, of a row the principal may not see, which is one more reason to seal cursors that leave your code. `CountVisible` has no order: a count doesn't need one.

### Writes

A write has to be checked before it happens, and on what it will do: which columns change, to what, and whether the writer can still see the row afterwards. `Gate.Authorize` decides one write (a create, a delete, an update op with its patch, or an upsert) and `Gate.AuthorizeMany` decides one op over many rows, in a mode you choose, `WriteAllOrNothing` or `WritePermittedOnly`. Either returns an `*Approval`, or not found, forbidden with the verdict of every check that denied it, or invalid, naming the column that can't be written.

The gate never writes. `Gate.Apply` hands your applier the rows it decided on, each in maps of its own (copies, so changing an approval's `Keys` changes nothing it applies), and checks every column of what the applier reports writing against them, so a write that isn't the one approved fails with `KindApply`. An applier that finds a row changed returns nil for it, and the outcome is a conflict. Only the gate that made an approval applies it, once. After `Apply`, or `UnsafeRawWrite` (a write the gate doesn't decide, audited with its reason), the gate is spent and every later call fails, because the write may have changed what the gate remembers.

Between a check and a write the world can change. An applier that writes only where the row is still as `Before` turns an edited row into a conflict, but a revoked fact needs locks: run the write in a transaction, and make its gate inside it, from loaders that lock what they read (`FOR UPDATE` on the rows written, `FOR SHARE` on the rows of the facts that allow). A gate keeps every row and fact it loads, so one made before the transaction would decide on what it read unlocked. SPEC.md section 14.3 has the details.

### Test kit

The `lamassutest` package checks the parts of a data layer the gate can't check for you. Each check takes a `context.Context` and returns nil when it holds, or a `*lamassutest.CheckError` listing every failure it found, so it works under `go test`, another runner or a plain program.

| Check                      | Fails when                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `CheckCandidates`          | a candidate fetcher (of rows or keys), fetched to its end, misses a row the gate allows, or returns one an exact scope rules out |
| `CheckExactCount`          | a count query for an exact scope counts other than the rows the gate allows                                                      |
| `CheckRelation`            | a relational fact's loader answers other than what its relation's rows hold, including two rows where a fact reads only one      |
| `CompareWithReference`     | the gate and a reference model you write apart from the policy decide a row and view differently                                 |
| `CheckImplies`             | a row allowed one view (a document's body) isn't allowed another (its envelope)                                                  |
| `CheckBoundaryCoversAllow` | a service acting about a subject sees less than the subject does                                                                 |

`AccessReport` writes who can see what as a Markdown table, a line per row and a column per principal: commit it, and every change of access shows in review. `NewMemorySources` gives loaders over a world held in memory, with a log of every call they answer.

## Differences from the TypeScript implementation

- Go can't type a string literal, so a resource, view, op or field name that doesn't fit fails when it is bound, not when the program compiles. A `go generate` step writing the structs and bindings from a policy document could move names to compile time, and may be added later.
- Integers are `int64`, and one beyond 2^53 fails the call that hands it in, as the gate holds integers to JSON's safe range.
- Three test vectors give a principal a field its kind doesn't have (a user with a scope, for one), which Go's principal structs can't hold, so they are skipped. Every other vector runs.
- Optional views have no typed form, so they use the untyped calls.
- The specification refuses a request field a call doesn't take (section 7.3). Go's requests are types (`Views`, `PageOptions`, `CountOptions`, a reason string), so such a field can't be written and the rule holds by construction; `CountOptions` has no order or optional views. A vector that gives a count either one runs as the usage error it expects.
- The rule builder writes a document, which `DefinePolicy` checks, where TypeScript's `buildPolicy` returns the policy. Its column and view names are strings it can't check, and a literal is wrapped in `Literal` where TypeScript takes the bare value. A record fact's field is `FactField`, as `Field` is the typed layer's patch field. `UnsafeCode` only names a code rule: the rule is declared in the resource's `Code` and its function passed to `DefinePolicy`, where TypeScript's `unsafeCode` takes all three.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/lamassu-go:verify
```

It has no `package.json`. The tests read the test vectors by relative path, and `project.json` lists `@leyman/lamassu-test-vectors` under `implicitDependencies`, so they rerun when the vectors change.
