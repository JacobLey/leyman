//nolint:wrapcheck // The tests check the gate's own errors, which their helpers hand back
package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"sync"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// labPolicy has a view for each path through the gate the vectors don't reach.
const labPolicy = `{
	"lamassu": "0.3",
	"subject": "string",
	"facts": [
		{"name": "teams", "type": "set<string>"},
		{"name": "flag", "type": "boolean"},
		{"name": "profile", "type": {"fields": {"level": "integer?"}, "nullable": true}}
	],
	"resources": {
		"folder": {
			"key": ["id"],
			"columns": {"id": "string", "ownerId": "string"},
			"immutable": [],
			"facts": [],
			"code": [{"name": "audited", "columns": ["ownerId"], "facts": []}],
			"views": {
				"main": {
					"columns": ["id", "ownerId"],
					"allow": [{"name": "owner", "condition": {"eq": [{"column": "ownerId"}, {"context": "subject"}]}}],
					"deny": [{"name": "audited", "condition": {"code": "audited"}}],
					"boundary": []
				}
			}
		},
		"item": {
			"key": ["id"],
			"columns": {
				"id": "string", "folderId": "string?", "tags": "set<string>", "level": "integer?", "at": "timestamp"
			},
			"immutable": [],
			"facts": [
				{"name": "owned", "key": ["folderId"], "type": {"fields": {"since": "timestamp"}, "nullable": true},
					"relation": "key"},
				{"name": "labels", "key": ["id"], "type": "set<string>"}
			],
			"code": [
				{"name": "flagged", "columns": ["level"], "facts": ["flag"]},
				{"name": "quick", "columns": ["level"], "facts": []},
				{"name": "teamed", "columns": ["level"], "facts": ["teams"]}
			],
			"views": {
				"main": {
					"columns": ["id", "level"],
					"allow": [{"name": "tagged", "condition": {"intersects": [{"column": "tags"}, {"fact": "teams"}]}}],
					"deny": [{"name": "flagged", "condition": {"code": "flagged"}}],
					"boundary": [{"name": "recent", "condition": {"gt": [{"column": "at"}, {"literal": 5}]}}]
				},
				"quick": {
					"columns": ["id"],
					"allow": [{"name": "quick", "condition": {"code": "quick"}}],
					"deny": [{"name": "quick", "condition": {"code": "quick"}}],
					"boundary": []
				},
				"junction": {
					"columns": ["id"],
					"allow": [{"name": "junction", "condition": {"or": [{"code": "quick"}]}}],
					"deny": [],
					"boundary": []
				},
				"teamed": {
					"columns": ["id"],
					"allow": [{"name": "teamed", "condition": {"code": "teamed"}}],
					"deny": [],
					"boundary": []
				},
				"inFolder": {
					"columns": ["id"],
					"allow": [{"name": "inFolder", "condition": {"visible": {"view": "folder.main", "via": ["folderId"]}}}],
					"deny": [],
					"boundary": []
				},
				"self": {
					"columns": ["id"],
					"allow": [{"name": "self", "condition": {"visible": {"view": "item.main", "via": ["id"]}}}],
					"deny": [],
					"boundary": []
				},
				"owned": {
					"columns": ["id"],
					"allow": [
						{"name": "owned", "condition": {"not": {"isNull": {"fact": "owned"}}}},
						{"name": "pro", "condition": {"ge": [{"fact": "profile", "field": "level"}, {"literal": 1}]}},
						{"name": "labelled", "condition": {"in": [{"literal": "a"}, {"fact": "labels"}]}}
					],
					"deny": [],
					"boundary": []
				}
			}
		}
	}
}`

var errApp = errors.New("the app's own error")

// labCode errs for a row of level 13, and is otherwise false (or, for folders, false unless the owner is "bad").
func labCode() lamassu.CodeRules {
	byLevel := func(row, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
		if row["level"] == float64(13) {
			return false, errApp
		}

		return false, nil
	}

	return lamassu.CodeRules{
		"folder": {"audited": func(row, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
			if row["ownerId"] == "bad" {
				return false, errApp
			}

			return false, nil
		}},
		"item": {"flagged": byLevel, "quick": byLevel, "teamed": byLevel},
	}
}

func labPolicyOf(t *testing.T) *lamassu.Policy {
	t.Helper()

	policy, err := lamassu.ParsePolicy([]byte(labPolicy), labCode())
	if err != nil {
		t.Fatal(err)
	}

	return policy
}

func fact(value any) lamassu.FactLoader {
	return func(context.Context, lamassu.LoaderContext) (any, error) {
		return value, nil
	}
}

func rowsOf(rows ...map[string]any) lamassu.RowLoader {
	byID := indexByID(rows)

	return loadEach(func(key map[string]any) map[string]any { return byID[key["id"]] })
}

// answering is a row fact loader, or a row loader, that returns the same whatever it is asked.
func answering[A any](answers []A, err error) batchLoader[A] {
	return func(context.Context, lamassu.LoaderContext, []map[string]any) ([]A, error) {
		return answers, err
	}
}

func noAudit(context.Context, lamassu.AuditEntry) error {
	return nil
}

func labSources() lamassu.Sources {
	return lamassu.Sources{
		Facts: map[string]lamassu.FactLoader{"teams": fact([]any{"a"}), "flag": fact(false)},
		Resources: map[string]lamassu.ResourceSources{
			"folder": {Load: rowsOf(map[string]any{"id": "f1", "ownerId": "ada"}), Facts: nil},
			"item": {Load: rowsOf(item("i1", 1)), Facts: map[string]lamassu.RowFactLoader{
				"labels": answerEach(func(map[string]any) any { return []any{"a"} }),
			}},
		},
	}
}

func item(id string, level any) map[string]any {
	return map[string]any{"id": id, "folderId": "f1", "tags": []any{"a"}, "level": level, "at": float64(10)}
}

func labGate(ctx context.Context, t *testing.T, sources lamassu.Sources, audit lamassu.AuditSink) *lamassu.Gate {
	t.Helper()

	gate, err := lamassu.NewGate(ctx, labPolicyOf(t), lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(100), Sources: sources, Audit: audit,
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

func expectKind(t *testing.T, label string, err error, kind lamassu.Kind) {
	t.Helper()

	var gateErr *lamassu.Error
	if !errors.As(err, &gateErr) || gateErr.Kind != kind {
		t.Errorf("%s: want a %s error, got %v", label, kind, err)
	}
}

func TestAGateNeedsAPolicy(t *testing.T) {
	t.Parallel()

	for name, policy := range map[string]*lamassu.Policy{"no policy": nil, "a zero policy": {}} {
		_, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Sources: labSources(), Audit: noAudit,
		})
		expectKind(t, name, err, lamassu.KindUsage)
	}
}

func TestNewGate(t *testing.T) {
	t.Parallel()

	policy := labPolicyOf(t)
	valid := lamassu.GateOptions{Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Sources: labSources(), Audit: noAudit}
	withSources := func(edit func(sources *lamassu.Sources)) lamassu.GateOptions {
		options := valid
		options.Sources = labSources()
		edit(&options.Sources)

		return options
	}
	withPrincipal := func(principal lamassu.Principal) lamassu.GateOptions {
		options := valid
		options.Principal = principal

		return options
	}

	for name, options := range map[string]lamassu.GateOptions{
		"unsafe now": {Principal: valid.Principal, Now: time.UnixMilli(1 << 60), Sources: valid.Sources, Audit: noAudit},
		// Far enough away that its milliseconds wrap around, to 0
		"a far now":      {Principal: valid.Principal, Now: time.Unix(1<<61, 0), Sources: valid.Sources, Audit: noAudit},
		"no now":         {Principal: valid.Principal, Now: time.Time{}, Sources: valid.Sources, Audit: noAudit},
		"no audit":       {Principal: valid.Principal, Now: time.UnixMilli(0), Sources: valid.Sources, Audit: nil},
		"no principal":   withPrincipal(nil),
		"subject type":   withPrincipal(lamassu.User{ID: 1}),
		"blank name":     withPrincipal(lamassu.Service{Name: " ", About: "ada", Scope: []string{}}),
		"blank reason":   withPrincipal(lamassu.UnboundedService{Name: "x", Reason: "", Scope: []string{}}),
		"nil scope":      withPrincipal(lamassu.Delegated{User: "ada", Agent: "bot", Scope: nil}),
		"unknown scope":  withPrincipal(lamassu.Delegated{User: "ada", Agent: "bot", Scope: []string{"item.nope"}}),
		"unknown fact":   withSources(func(sources *lamassu.Sources) { sources.Facts["nope"] = fact(1) }),
		"no deny source": withSources(func(sources *lamassu.Sources) { sources.Facts["flag"] = nil }),
		"unknown resource": withSources(func(sources *lamassu.Sources) {
			sources.Resources["nope"] = lamassu.ResourceSources{Load: nil, Facts: nil}
		}),
		"unknown row fact": withSources(func(sources *lamassu.Sources) {
			sources.Resources["item"] = lamassu.ResourceSources{
				Load: nil, Facts: map[string]lamassu.RowFactLoader{"nope": failingLoader[lamassu.Answer]},
			}
		}),
	} {
		_, err := lamassu.NewGate(t.Context(), policy, options)
		expectKind(t, name, err, lamassu.KindUsage)
	}

	// A nil loader is not given, even under a name the policy doesn't declare
	options := withSources(func(sources *lamassu.Sources) {
		sources.Facts["nope"] = nil
		sources.Resources["item"].Facts["nope"] = nil
	})
	if _, err := lamassu.NewGate(t.Context(), policy, options); err != nil {
		t.Error(err)
	}

	unbounded := withPrincipal(lamassu.UnboundedService{Name: "indexer", Reason: "reindex", Scope: []string{}})
	unbounded.Audit = func(context.Context, lamassu.AuditEntry) error { return errApp }

	if _, err := lamassu.NewGate(t.Context(), policy, unbounded); !errors.Is(err, errApp) {
		t.Errorf("a sink refusing an unbounded service fails creation: %v", err)
	}
}

func TestSubjects(t *testing.T) {
	t.Parallel()

	document := baseDocument(t)
	document["subject"] = "integer"
	applyChange(t, document, change{"/resources/folder/views/main/allow/0/condition/eq/1", map[string]any{
		"literal": "x",
	}})

	policy, err := lamassu.DefinePolicy(document, baseCode())
	if err != nil {
		t.Fatal(err)
	}

	gate := func(principal lamassu.Principal) error {
		_, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: principal, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{
				Facts: map[string]lamassu.FactLoader{"teams": fact([]any{})}, Resources: nil,
			},
		})

		return err
	}

	expectKind(t, "a string subject", gate(lamassu.User{ID: "ada"}), lamassu.KindUsage)

	for _, principal := range []lamassu.Principal{
		lamassu.User{ID: 7},
		lamassu.Service{Name: "mailer", About: uint8(7), Scope: []string{"item.main"}},
		lamassu.Delegated{User: float64(7), Agent: "bot", Scope: []string{"item.edit", "item.create", "item.main"}},
	} {
		if err := gate(principal); err != nil {
			t.Errorf("%#v: %v", principal, err)
		}
	}
}

func TestCallArguments(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := labGate(t.Context(), t, labSources(), noAudit)
	main := lamassu.Views{Required: []string{"main"}, Optional: nil}
	rows := []map[string]any{item("i1", 1)}

	for name, run := range map[string]func(resource string, views lamassu.Views) error{
		"filter": func(resource string, views lamassu.Views) error {
			_, err := gate.Filter(ctx, resource, rows, views)

			return err
		},
		"require": func(resource string, views lamassu.Views) error {
			_, err := gate.Require(ctx, resource, rows, views)

			return err
		},
		"read": func(resource string, views lamassu.Views) error {
			_, err := gate.Read(ctx, resource, map[string]any{"id": "i1"}, views)

			return err
		},
		"explain": func(resource string, views lamassu.Views) error {
			_, err := gate.Explain(ctx, resource, rows, views)

			return err
		},
		"fromCopies": func(resource string, views lamassu.Views) error {
			_, err := gate.FromCopies(ctx, resource, rows, views)

			return err
		},
		"fromKeys": func(resource string, views lamassu.Views) error {
			_, err := gate.FromKeys(ctx, resource, rows, views, lamassu.KeysFilter)

			return err
		},
	} {
		expectKind(t, name+" of an unknown resource", run("nope", main), lamassu.KindUsage)
		expectKind(t, name+" of no view", run("item", lamassu.Views{Required: nil, Optional: nil}), lamassu.KindUsage)
		expectKind(t, name+" of an unknown view", run("item", lamassu.Views{Required: []string{"nope"}, Optional: nil}),
			lamassu.KindUsage)
		expectKind(t, name+" of a view twice", run("item", lamassu.Views{
			Required: []string{"main"}, Optional: []string{"main"},
		}), lamassu.KindUsage)
	}
}

func TestCallRows(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := labGate(ctx, t, labSources(), noAudit)
	main := lamassu.Views{Required: []string{"main"}, Optional: nil}
	rows := []map[string]any{item("i1", 1)}

	for name, run := range map[string]func(rows []map[string]any) error{
		"filter": func(rows []map[string]any) error {
			_, err := gate.Filter(ctx, "item", rows, main)

			return err
		},
		"require": func(rows []map[string]any) error {
			_, err := gate.Require(ctx, "item", rows, main)

			return err
		},
		"explain": func(rows []map[string]any) error {
			_, err := gate.Explain(ctx, "item", rows, main)

			return err
		},
		"fromCopies": func(rows []map[string]any) error {
			_, err := gate.FromCopies(ctx, "item", rows, main)

			return err
		},
		"unsafeBypass": func(rows []map[string]any) error {
			_, err := gate.UnsafeBypass(ctx, "item", rows, "migration")

			return err
		},
	} {
		expectKind(t, name+" of a nil row", run([]map[string]any{nil}), lamassu.KindRow)
		expectKind(t, name+" of a row without its key", run([]map[string]any{{"level": 1}}), lamassu.KindRow)
	}

	_, err := gate.Read(ctx, "item", map[string]any{"id": "i1", "level": 1}, main)
	expectKind(t, "read by more than the key", err, lamassu.KindUsage)

	_, err = gate.Read(ctx, "item", nil, main)
	expectKind(t, "read by a nil key", err, lamassu.KindUsage)

	_, err = gate.FromKeys(ctx, "item", []map[string]any{{"id": 1}}, main, lamassu.KeysFilter)
	expectKind(t, "fromKeys of an invalid key", err, lamassu.KindUsage)

	_, err = gate.FromKeys(ctx, "item", rows, main, "")
	expectKind(t, "fromKeys without a mode", err, lamassu.KindUsage)

	_, err = gate.UnsafeBypass(ctx, "nope", rows, "migration")
	expectKind(t, "bypass of an unknown resource", err, lamassu.KindUsage)

	_, err = gate.UnsafeBypass(ctx, "item", rows, " ")
	expectKind(t, "bypass with a blank reason", err, lamassu.KindUsage)
}

func TestLoaderContracts(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	main := lamassu.Views{Required: []string{"main"}, Optional: nil}
	key := map[string]any{"id": "i1"}
	readWith := func(load lamassu.RowLoader) error {
		sources := labSources()
		sources.Resources["item"] = lamassu.ResourceSources{Load: load, Facts: nil}

		_, err := labGate(ctx, t, sources, noAudit).Read(ctx, "item", key, main)

		return err
	}

	for name, load := range map[string]lamassu.RowLoader{
		"no row":         answering([]map[string]any{}, nil),
		"too many":       answering([]map[string]any{item("i1", 1), nil}, nil),
		"another key":    answering([]map[string]any{item("i2", 1)}, nil),
		"an invalid row": rowsOf(item("i1", "high")),
		"an invalid key": answering([]map[string]any{{"id": 1}}, nil),
	} {
		expectKind(t, name, readWith(load), lamassu.KindLoader)
	}

	if err := readWith(failingLoader); !errors.Is(err, errApp) {
		t.Errorf("a loader's error fails the call unchanged: %v", err)
	}

	sources := labSources()
	sources.Resources["item"] = lamassu.ResourceSources{Load: nil, Facts: nil}

	_, err := labGate(t.Context(), t, sources, noAudit).Read(ctx, "item", key, main)
	expectKind(t, "read without a load", err, lamassu.KindUsage)

	// A loaded row is copied, and checked only for the columns a call reads
	sources = labSources()
	sources.Resources["item"] = lamassu.ResourceSources{
		Load: rowsOf(map[string]any{"id": "i1", "folderId": "f1", "tags": "unread"}), Facts: nil,
	}

	read, err := labGate(t.Context(), t, sources, noAudit).Read(ctx, "item", key, lamassu.Views{
		Required: []string{"inFolder"}, Optional: nil,
	})
	if err != nil || !read.Found {
		t.Errorf("read through a delegation: %v, %v", read, err)
	}

	_, err = labGate(t.Context(), t, sources, noAudit).FromKeys(ctx, "item", []map[string]any{key}, main, lamassu.KeysFilter)
	expectKind(t, "fromKeys of a row missing a column", err, lamassu.KindLoader)
}

func TestFactContracts(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	explain := func(sources lamassu.Sources, view string, rows ...map[string]any) error {
		_, err := labGate(ctx, t, sources, noAudit).Explain(ctx, "item", rows, lamassu.Views{
			Required: []string{view}, Optional: nil,
		})

		return err
	}

	for name, value := range map[string]any{
		"not a set":     "a",
		"a bad element": []any{1},
		"null":          nil,
	} {
		sources := labSources()
		sources.Facts["teams"] = fact(value)
		expectKind(t, "a viewer fact of "+name, explain(sources, "main", item("i1", 1)), lamassu.KindLoader)
	}

	for name, value := range map[string]any{
		"not an object":   "high",
		"missing a field": map[string]any{},
	} {
		sources := labSources()
		sources.Facts["profile"] = fact(value)
		expectKind(t, "a record of "+name, explain(sources, "owned", item("i1", 1)), lamassu.KindLoader)
	}

	sources := labSources()
	sources.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) { return nil, errApp }

	if err := explain(sources, "main", item("i1", 1)); !errors.Is(err, errApp) {
		t.Errorf("a viewer fact loader's error fails the call unchanged: %v", err)
	}

	// A relational record fact keyed by null is null, without asking
	sources = labSources()
	sources.Facts["profile"] = fact(map[string]any{"level": float64(2)})
	sources.Resources["item"].Facts["owned"] = failingLoader[lamassu.Answer]

	row := item("i1", 1)
	row["folderId"] = nil

	if err := explain(sources, "owned", row); err != nil {
		t.Error(err)
	}
}

func TestFailedLoadsAreMemoized(t *testing.T) {
	t.Parallel()

	calls := 0
	sources := labSources()
	sources.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) {
		calls++

		return nil, errApp
	}

	gate := labGate(t.Context(), t, sources, noAudit)
	for range 2 {
		_, err := gate.Filter(t.Context(), "item", []map[string]any{item("i1", 1)}, lamassu.Views{
			Required: []string{"main"}, Optional: nil,
		})
		if !errors.Is(err, errApp) {
			t.Errorf("want the loader's error, got %v", err)
		}
	}

	if calls != 1 {
		t.Errorf("a failed load is asked once, not %d times", calls)
	}
}

// TestRowFactAnswersAreMatchedByKey gives a row fact's loader answers in another order than its keys, which hold, and
// every set of answers that doesn't give each key asked for one value, which fails the whole load, for good.
func TestRowFactAnswersAreMatchedByKey(t *testing.T) {
	t.Parallel()

	// Folder f1's items are owned, f2's aren't
	rows := []map[string]any{inFolderOf("i1", "f1"), inFolderOf("i2", "f2"), inFolderOf("i3", "f1")}
	since := map[string]any{"since": float64(1)}
	named := func(folder any, value any) lamassu.Answer {
		return lamassu.Answer{Key: map[string]any{"folderId": folder, "name": "unread"}, Value: value}
	}

	reversed := labGate(t.Context(), t, ownedSources(answering([]lamassu.Answer{named("f2", nil), named("f1", since)}, nil)), noAudit)
	if got := ownedIDs(t, reversed, rows...); got != "[i1 i3]" {
		t.Errorf("answers in another order: %s", got)
	}

	for message, answers := range map[string][]lamassu.Answer{
		`didn't answer key {"folderId":"f2"} (nil is an answer; a missing one fails closed)`: {named("f1", since)},
		`answered key {"folderId":"f1"} twice`:                                               {named("f1", since), named("f1", since), named("f2", nil)},
		`answered key {"folderId":"f3"}, which it wasn't asked for`: {
			named("f1", since), named("f2", nil), named("f3", nil),
		},
		`answered with a key whose folderId is missing`:             {named("f1", since), {Key: nil, Value: nil}},
		`answered with a key whose folderId must be string?, got 2`: {named("f1", since), named(2, nil)},
		`key {"folderId":"f2"}: must be an object, got "ada"`:       {named("f1", since), named("f2", "ada")},
	} {
		gate := labGate(t.Context(), t, ownedSources(answering(answers, nil)), noAudit)

		// The second call needs only the key that was answered well
		for _, asked := range [][]map[string]any{rows, rows[:1]} {
			_, err := gate.Filter(t.Context(), "item", asked, lamassu.Views{Required: []string{"owned"}, Optional: nil})
			if want := "lamassu loader error: loader item.owned: " + message; err == nil || err.Error() != want {
				t.Errorf("got %v, not %s", err, want)
			}
		}
	}
}

func TestPanickingLoaders(t *testing.T) {
	t.Parallel()

	main := lamassu.Views{Required: []string{"main"}, Optional: nil}
	owned := lamassu.Views{Required: []string{"owned"}, Optional: nil}
	rows := []map[string]any{item("i1", 1)}
	sources := labSources()
	sources.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) { panic(errApp) }
	sources.Resources["item"].Facts["labels"] = func(context.Context, lamassu.LoaderContext, []map[string]any) (
		[]lamassu.Answer, error,
	) {
		panic(errApp)
	}
	sources.Resources["item"] = lamassu.ResourceSources{
		Load: func(context.Context, lamassu.LoaderContext, []map[string]any) ([]map[string]any, error) {
			panic(errApp)
		},
		Facts: sources.Resources["item"].Facts,
	}
	gate := labGate(t.Context(), t, sources, noAudit)

	for name, run := range map[string]func() error{
		"viewer fact": func() error {
			_, err := gate.Filter(t.Context(), "item", rows, main)

			return err
		},
		"row fact": func() error {
			_, err := gate.Filter(t.Context(), "item", rows, owned)

			return err
		},
		"rows": func() error {
			_, err := gate.Read(t.Context(), "item", map[string]any{"id": "i1"}, main)

			return err
		},
	} {
		func() {
			defer func() {
				if recovered, _ := recover().(error); !errors.Is(recovered, errApp) {
					t.Errorf("%s: the panic goes on", name)
				}
			}()

			_ = run() // It panics
		}()

		// A later call needing the load fails closed
		expectKind(t, name+" after a panic", run(), lamassu.KindLoader)
	}
}

func TestConcurrentLoads(t *testing.T) {
	t.Parallel()

	started, release := make(chan struct{}), make(chan struct{})
	calls := 0
	sources := labSources()
	sources.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) {
		calls++

		close(started)
		<-release

		return []any{"a"}, nil
	}

	gate := labGate(t.Context(), t, sources, noAudit)
	main := lamassu.Views{Required: []string{"main"}, Optional: nil}
	rows := []map[string]any{item("i1", 1)}

	var group sync.WaitGroup

	group.Add(2)

	go func() {
		defer group.Done()

		if result, err := gate.Filter(t.Context(), "item", rows, main); err != nil || len(result.Visible) != 1 {
			t.Errorf("the first call: %v, %v", result, err)
		}
	}()

	<-started

	cancelled, cancel := context.WithCancel(t.Context())
	cancel()

	if _, err := gate.Filter(cancelled, "item", rows, main); !errors.Is(err, context.Canceled) {
		t.Errorf("a call awaiting a load stops with its context: %v", err)
	}

	go func() {
		defer group.Done()

		if result, err := gate.Filter(t.Context(), "item", rows, main); err != nil || len(result.Visible) != 1 {
			t.Errorf("a call sharing the load: %v, %v", result, err)
		}
	}()

	// Whether the second call awaits the load in flight or finds it memoized, it shares the one load
	close(release)
	group.Wait()

	if calls != 1 {
		t.Errorf("a load in flight is shared, not asked %d times", calls)
	}
}

// keysAsked records the keys each call of a loader asked for, answering each with the value given.
type keysAsked struct {
	mu    sync.Mutex
	asked [][]any
}

func (k *keysAsked) loader(column string, value func(key map[string]any) any) lamassu.RowFactLoader {
	answer := answerEach(value)

	return func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		ids := make([]any, len(keys))
		for index, key := range keys {
			ids[index] = key[column]
		}

		k.mu.Lock()
		k.asked = append(k.asked, ids)
		k.mu.Unlock()

		return answer(ctx, loader, keys)
	}
}

func (k *keysAsked) text() string {
	k.mu.Lock()
	defer k.mu.Unlock()

	return fmt.Sprint(k.asked)
}

func inFolderOf(id, folder string) map[string]any {
	row := item(id, 1)
	row["folderId"] = folder

	return row
}

// ownedSources answer the owned fact with the loader given and the labels fact with none, so the owned view allows
// only an owned row.
func ownedSources(owned lamassu.RowFactLoader) lamassu.Sources {
	sources := labSources()
	sources.Resources["item"].Facts["owned"] = owned
	sources.Resources["item"].Facts["labels"] = answerEach(func(map[string]any) any { return []any{} })

	return sources
}

// ownsF1 is the owned fact of folder f1, and null for any other folder.
func ownsF1(key map[string]any) any {
	if key["folderId"] == "f1" {
		return map[string]any{"since": float64(1)}
	}

	return nil
}

// ownedIDs are the ids of the rows a filter for the owned view returns.
func ownedIDs(t *testing.T, gate *lamassu.Gate, rows ...map[string]any) string {
	t.Helper()

	result, err := gate.Filter(t.Context(), "item", rows, lamassu.Views{Required: []string{"owned"}, Optional: nil})
	if err != nil {
		t.Error(err)
	}

	ids := make([]any, len(result.Visible))
	for index, row := range result.Visible {
		ids[index] = row["id"]
	}

	return fmt.Sprint(ids)
}

// A row fact is loaded once per key for the gate: a row finds the value whichever row or call loaded its key (SPEC.md
// section 6).
func TestRowFactsAreMemoizedByKey(t *testing.T) {
	t.Parallel()

	asked := &keysAsked{mu: sync.Mutex{}, asked: nil}
	gate := labGate(t.Context(), t, ownedSources(asked.loader("folderId", ownsF1)), noAudit)

	// Rows of one call sharing a key
	got := ownedIDs(t, gate, inFolderOf("i1", "f1"), inFolderOf("i2", "f2"), inFolderOf("i3", "f1"))
	if got != "[i1 i3]" || asked.text() != "[[f1 f2]]" {
		t.Errorf("one call: visible %s, asked %s", got, asked.text())
	}

	// Rows of a later call whose keys an earlier one loaded, with a key of their own
	got = ownedIDs(t, gate, inFolderOf("i4", "f2"), inFolderOf("i5", "f3"), inFolderOf("i6", "f1"))
	if got != "[i6]" || asked.text() != "[[f1 f2] [f3]]" {
		t.Errorf("a later call: visible %s, asked %s", got, asked.text())
	}
}

// A call needing a row fact key another call is loading awaits that load, and reads its value once it settles.
func TestRowFactsInFlightAreShared(t *testing.T) {
	t.Parallel()

	owned := lamassu.Views{Required: []string{"owned"}, Optional: nil}
	started, release := make(chan struct{}), make(chan struct{})
	asked := &keysAsked{mu: sync.Mutex{}, asked: nil}
	load := asked.loader("folderId", ownsF1)
	gate := labGate(t.Context(), t, ownedSources(
		func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
			close(started)
			<-release

			return load(ctx, loader, keys)
		},
	), noAudit)

	var group sync.WaitGroup

	group.Go(func() {
		got := ownedIDs(t, gate, inFolderOf("i1", "f1"))
		if got != "[i1]" {
			t.Errorf("the call loading: %s", got)
		}
	})

	<-started

	cancelled, cancel := context.WithCancel(t.Context())
	cancel()

	if _, err := gate.Filter(cancelled, "item", []map[string]any{inFolderOf("i2", "f1")}, owned); !errors.Is(err,
		context.Canceled) {
		t.Errorf("a call awaiting a row fact stops with its context: %v", err)
	}

	group.Go(func() {
		got := ownedIDs(t, gate, inFolderOf("i3", "f1"))
		if got != "[i3]" {
			t.Errorf("a call awaiting the load: %s", got)
		}
	})

	time.Sleep(10 * time.Millisecond)
	close(release)
	group.Wait()

	if asked.text() != "[[f1]]" {
		t.Errorf("a row fact in flight is shared, not asked %s", asked.text())
	}
}

// A failed row fact load fails every call needing one of its keys, for the gate's lifetime, without asking again.
func TestFailedRowFactsAreMemoized(t *testing.T) {
	t.Parallel()

	calls := 0
	gate := labGate(t.Context(), t, ownedSources(
		func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
			calls++

			return nil, errApp
		},
	), noAudit)

	for _, rows := range [][]map[string]any{
		{inFolderOf("i1", "f1")},
		{inFolderOf("i2", "f1")},
		{inFolderOf("i1", "f1"), inFolderOf("i3", "f1")},
	} {
		_, err := gate.Filter(t.Context(), "item", rows, lamassu.Views{Required: []string{"owned"}, Optional: nil})
		if !errors.Is(err, errApp) {
			t.Errorf("want the loader's error, got %v", err)
		}
	}

	if calls != 1 {
		t.Errorf("a failed row fact is asked once, not %d times", calls)
	}
}

// panicCase is a loader that panics once started and released, and the error it leaves for every call needing it.
type panicCase struct {
	name, view, message string
	sources             func(load func()) lamassu.Sources
}

// A loader that panics fails every call awaiting it, with the same error as a call made after it.
func TestPanickingLoadersFailTheirWaiters(t *testing.T) {
	t.Parallel()

	for _, test := range []panicCase{
		{
			name: "viewer fact", view: "main", message: "lamassu loader error: loader teams: panicked: the app's own error",
			sources: func(load func()) lamassu.Sources {
				sources := labSources()
				sources.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) {
					load()

					return nil, errApp
				}

				return sources
			},
		},
		{
			name: "row fact", view: "owned", message: "lamassu loader error: loader item.owned: panicked: the app's own error",
			sources: func(load func()) lamassu.Sources {
				return ownedSources(func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer,
					error,
				) {
					load()

					return nil, errApp
				})
			},
		},
	} {
		failsWaiters(t, test)
	}
}

func failsWaiters(t *testing.T, test panicCase) {
	t.Helper()

	started, release := make(chan struct{}), make(chan struct{})
	gate := labGate(t.Context(), t, test.sources(func() {
		close(started)
		<-release
		panic(errApp)
	}), noAudit)
	views := lamassu.Views{Required: []string{test.view}, Optional: nil}
	rows := []map[string]any{item("i1", 1)}

	var group sync.WaitGroup

	group.Go(func() {
		defer func() {
			if recovered, _ := recover().(error); !errors.Is(recovered, errApp) {
				t.Errorf("%s: the panic reaches the call loading", test.name)
			}
		}()

		_, _ = gate.Filter(t.Context(), "item", rows, views) // It panics
	})

	<-started

	group.Go(func() {
		if _, err := gate.Filter(t.Context(), "item", rows, views); err == nil || err.Error() != test.message {
			t.Errorf("%s: a call awaiting the load fails with %v", test.name, err)
		}
	})

	time.Sleep(10 * time.Millisecond)
	close(release)
	group.Wait()

	if _, err := gate.Filter(t.Context(), "item", rows, views); err == nil || err.Error() != test.message {
		t.Errorf("%s: a call after the panic fails with %v", test.name, err)
	}
}

// TestCodeRulesAreAuditedHoweverTheCallEnds ends a call after a code rule ran, by its context and by a panic of the
// rule: the run is audited all the same, by a sink whose context goes on.
func TestCodeRulesAreAuditedHoweverTheCallEnds(t *testing.T) {
	t.Parallel()

	for name, rule := range map[string]lamassu.CodeRule{
		"context": func(map[string]any, map[string]any, lamassu.RuleContext) (bool, error) { return false, nil },
		"panic":   func(map[string]any, map[string]any, lamassu.RuleContext) (bool, error) { panic(errApp) },
	} {
		code := labCode()
		code["item"]["quick"] = rule

		policy, err := lamassu.ParsePolicy([]byte(labPolicy), code)
		if err != nil {
			t.Fatal(err)
		}

		ctx, cancel := context.WithCancel(t.Context())
		sources := labSources()
		sources.Facts["teams"] = func(ctx context.Context, _ lamassu.LoaderContext) (any, error) {
			cancel()
			<-ctx.Done()

			return nil, ctx.Err()
		}
		sink := &countingSink{lock: sync.Mutex{}, received: map[string]int{}}

		gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(100), Sources: sources,
			Audit: func(ctx context.Context, entry lamassu.AuditEntry) error {
				return errors.Join(ctx.Err(), sink.write(ctx, entry))
			},
		})
		if err != nil {
			t.Fatal(err)
		}

		func() {
			defer func() {
				if recovered, _ := recover().(error); (name == "panic") != errors.Is(recovered, errApp) {
					t.Errorf("%s: panicked with %v", name, recovered)
				}
			}()

			// The quick view runs its code rule before the main view's fact loads
			_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", 1)}, lamassu.Views{
				Required: []string{"quick", "main"}, Optional: nil,
			})
			if !errors.Is(err, context.Canceled) {
				t.Errorf("%s: %v", name, err)
			}
		}()

		sink.take(t, map[string]any{
			"kind": "code-rule", "principal": map[string]any{"kind": "user", "id": "ada"}, "resource": "item",
			"rule": "quick", "keys": []any{map[string]any{"id": "i1"}}, "now": 100,
		})
		cancel()
	}
}

func TestCodeRuleErrors(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	views := func(view string) lamassu.Views { return lamassu.Views{Required: []string{view}, Optional: nil} }

	for name, run := range map[string]func(gate *lamassu.Gate) error{
		"a deny rule at tier 0": func(gate *lamassu.Gate) error {
			_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", float64(13))}, views("quick"))

			return err
		},
		"a deny rule after a load": func(gate *lamassu.Gate) error {
			_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", float64(13))}, views("main"))

			return err
		},
		"a rule in play after a load": func(gate *lamassu.Gate) error {
			_, err := gate.Explain(ctx, "item", []map[string]any{item("i1", float64(13))}, views("teamed"))

			return err
		},
		"a junction": func(gate *lamassu.Gate) error {
			_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", float64(13))}, views("junction"))

			return err
		},
		"a delegation's load": func(*lamassu.Gate) error {
			sources := labSources()
			sources.Resources["folder"] = lamassu.ResourceSources{Load: failingLoader[map[string]any], Facts: nil}

			_, err := labGate(ctx, t, sources, noAudit).Filter(ctx, "item", []map[string]any{item("i1", 1)},
				views("inFolder"))

			return err
		},
		"a self-delegation": func(gate *lamassu.Gate) error {
			_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", float64(13))}, views("self"))

			return err
		},
		"a delegation": func(*lamassu.Gate) error {
			sources := labSources()
			sources.Resources["folder"] = lamassu.ResourceSources{
				Load: rowsOf(map[string]any{"id": "f1", "ownerId": "bad"}), Facts: nil,
			}

			_, err := labGate(ctx, t, sources, noAudit).Filter(ctx, "item", []map[string]any{item("i1", 1)},
				views("inFolder"))

			return err
		},
	} {
		if err := run(labGate(t.Context(), t, labSources(), noAudit)); !errors.Is(err, errApp) {
			t.Errorf("%s: a code rule's error fails the call unchanged, got %v", name, err)
		}
	}
}

func TestAuditRefusals(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	views := func(view string) lamassu.Views { return lamassu.Views{Required: []string{view}, Optional: nil} }
	sources := labSources()
	sources.Resources["folder"] = lamassu.ResourceSources{
		Load: rowsOf(map[string]any{"id": "f1", "ownerId": 1}), Facts: nil,
	}
	_, err := labGate(t.Context(), t, sources, noAudit).Filter(ctx, "item", []map[string]any{item("i1", 1)}, views("inFolder"))
	expectKind(t, "a delegation's invalid row", err, lamassu.KindLoader)

	refusing := func(_ context.Context, entry lamassu.AuditEntry) error {
		if entry.Kind == lamassu.AuditCodeRule {
			return errApp
		}

		return nil
	}

	_, err = labGate(t.Context(), t, labSources(), refusing).Filter(ctx, "item", []map[string]any{item("i1", 1)}, views("quick"))
	if !errors.Is(err, errApp) {
		t.Errorf("a sink refusing a code rule's entry fails the call: %v", err)
	}

	_, err = labGate(t.Context(), t, labSources(), refusing).UnsafeBypass(ctx, "item", nil, "migration")
	if err != nil {
		t.Errorf("a bypass the sink accepts: %v", err)
	}

	_, err = labGate(t.Context(), t, labSources(), func(context.Context, lamassu.AuditEntry) error { return errApp }).
		UnsafeBypass(ctx, "item", nil, "migration")
	if !errors.Is(err, errApp) {
		t.Errorf("a sink refusing a bypass fails it: %v", err)
	}
}

func TestValues(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := labGate(t.Context(), t, labSources(), noAudit)
	main := lamassu.Views{Required: []string{"main"}, Optional: nil}

	row := item("i1", int16(1))
	row["at"] = time.UnixMilli(10)
	row["tags"] = []string{"a", "a"}

	if result, err := gate.Filter(ctx, "item", []map[string]any{row}, main); err != nil || len(result.Visible) != 1 {
		t.Errorf("Go values: %v, %v", result, err)
	}

	for name, value := range map[string]map[string]any{
		"a bad timestamp":    {"at": time.UnixMilli(1 << 60)},
		"a null":             {"at": nil},
		"a set of numbers":   {"tags": []any{1}},
		"a set that isn't":   {"tags": "a"},
		"a value of no type": {"level": make(chan int)},
	} {
		bad := item("i1", 1)
		maps.Copy(bad, value)

		_, err := gate.Filter(ctx, "item", []map[string]any{bad}, main)
		expectKind(t, name, err, lamassu.KindRow)

		if err != nil && err.Error() == "" {
			t.Errorf("%s: no message", name)
		}
	}
}

func TestCopies(t *testing.T) {
	t.Parallel()

	// A delegation via a mutable column isn't copy-safe, so the copy can't decide it
	result, err := labGate(t.Context(), t, labSources(), noAudit).FromCopies(t.Context(), "item",
		[]map[string]any{item("i1", 1)}, lamassu.Views{Required: []string{"inFolder"}, Optional: nil})
	if err != nil || len(result.Recheck) != 1 {
		t.Errorf("want the row to recheck: %v, %v", result, err)
	}
}

func TestCodeRuleWithoutSource(t *testing.T) {
	t.Parallel()

	sources := labSources()
	sources.Facts["teams"] = nil

	verdicts, err := labGate(t.Context(), t, sources, noAudit).Explain(t.Context(), "item", []map[string]any{item("i1", 1)},
		lamassu.Views{Required: []string{"teamed"}, Optional: nil})
	if err != nil || len(verdicts) != 1 || verdicts[0].Rules[0].Outcome != "unknown" {
		t.Errorf("a code rule reading a fact without a source is unknown: %v, %v", verdicts, err)
	}
}

func TestMarshalling(t *testing.T) {
	t.Parallel()

	for _, principal := range []lamassu.Principal{
		lamassu.User{ID: "ada"},
		lamassu.Delegated{User: "ada", Agent: "bot", Scope: []string{}},
		lamassu.Service{Name: "mailer", About: "ada", Scope: []string{}},
		lamassu.UnboundedService{Name: "indexer", Reason: "reindex", Scope: []string{}},
	} {
		if _, err := json.Marshal(principal); err != nil {
			t.Error(err)
		}
	}

	unwritable := lamassu.User{ID: make(chan int)}
	if _, err := json.Marshal(unwritable); err == nil {
		t.Error("a principal of no JSON value can't be written")
	}

	entry := lamassu.AuditEntry{
		Kind: lamassu.AuditBypass, Principal: unwritable, Resource: "", Rule: "", Keys: nil, Reason: "", Now: 0,
	}
	if _, err := json.Marshal(entry); err == nil {
		t.Error("an entry of no JSON value can't be written")
	}
}
