//nolint:wrapcheck // The tests check the gate's own errors, which their helpers hand back
package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// itemFetcher hands out items in order, as rows or keys, after the key it is given.
func itemFetcher(byKeys bool, rows ...map[string]any) lamassu.Fetcher {
	return func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		start := 0

		for index, row := range rows {
			if request.After != nil && row["id"] == request.After["id"] {
				start = index + 1
			}
		}

		batch := rows[start:min(start+request.Limit, len(rows))]
		if byKeys {
			return lamassu.KeyCandidates(batch), nil
		}

		return lamassu.RowCandidates(batch), nil
	}
}

func failingFetcher(context.Context, lamassu.CandidateRequest) (lamassu.Candidates, error) {
	return lamassu.Candidates{}, errApp
}

// sealing seals a key as "sealed:" and its id, and opens only what it sealed.
func sealing() lamassu.CursorMode {
	return lamassu.SealedCursors(
		func(_ context.Context, key map[string]any) (string, error) {
			id, _ := key["id"].(string)
			if id == "i2" {
				return "", errApp
			}

			return "sealed:" + id, nil
		},
		func(_ context.Context, cursor string) (map[string]any, error) {
			opened, ok := strings.CutPrefix(cursor, "sealed:")
			if !ok {
				return nil, errApp
			}

			if opened == "" {
				return nil, nil
			}

			return map[string]any{"id": opened}, nil
		},
	)
}

func pageOptions(fetch lamassu.Fetcher, cursor lamassu.CursorMode, after any) lamassu.PageOptions {
	return lamassu.PageOptions{
		Views: lamassu.Views{Required: []string{"main"}, Optional: nil}, Fetch: fetch, Cursor: cursor, Limit: 1,
		After: after, BatchSize: 0, MaxFetches: 3, Order: nil,
	}
}

func TestSealedCursors(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := labGate(ctx, t, labSources(), noAudit)
	fetch := itemFetcher(false, item("i1", 1), item("i2", 1), item("i3", 1))

	page, err := gate.Page(ctx, "item", pageOptions(fetch, sealing(), nil))
	if err != nil || page.NextCursor != "sealed:i1" {
		t.Errorf("the first page: %v, %v", page, err)
	}

	if _, err := gate.Page(ctx, "item", pageOptions(fetch, sealing(), "sealed:i1")); !errors.Is(err, errApp) {
		t.Errorf("a seal's error fails the call unchanged: %v", err)
	}

	for name, after := range map[string]any{
		"a key":               map[string]any{"id": "i1"},
		"a string not sealed": "i1",
		"an invalid key":      "sealed:",
	} {
		_, err := gate.Page(ctx, "item", pageOptions(fetch, sealing(), after))
		expectKind(t, "after of "+name, err, lamassu.KindUsage)
	}
}

// TestAnOpenErrorKeepsItsCause fails a cursor's open with the app's own error, and with the context's: the call fails
// with a usage error, which both errors.Is and errors.As see through to the cause.
func TestAnOpenErrorKeepsItsCause(t *testing.T) {
	t.Parallel()

	gate := labGate(t.Context(), t, labSources(), noAudit)
	fetch := itemFetcher(false, item("i1", 1))
	opening := lamassu.SealedCursors(
		func(context.Context, map[string]any) (string, error) { return "", nil },
		func(ctx context.Context, cursor string) (map[string]any, error) {
			if cursor == "outage" {
				return nil, &outageError{service: "keys"}
			}

			return nil, ctx.Err()
		},
	)

	_, err := gate.Page(t.Context(), "item", pageOptions(fetch, opening, "outage"))
	expectKind(t, "an outage", err, lamassu.KindUsage)

	if outage := (*outageError)(nil); !errors.As(err, &outage) || outage.service != "keys" {
		t.Errorf("open's error isn't the cause: %v", err)
	}

	if !strings.HasSuffix(err.Error(), ": the keys service is down") {
		t.Errorf("the message leaves out the cause: %q", err.Error())
	}

	cancelled, cancel := context.WithCancel(t.Context())
	cancel()

	_, err = gate.Page(cancelled, "item", pageOptions(fetch, opening, "cancelled"))
	expectKind(t, "a cancelled context", err, lamassu.KindUsage)

	if !errors.Is(err, context.Canceled) || !errors.Is(err, lamassu.ErrUsage) {
		t.Errorf("a cancelled open: %v", err)
	}
}

// outageError is an app's own error type, for errors.As.
type outageError struct {
	service string
}

func (e *outageError) Error() string {
	return "the " + e.service + " service is down"
}

func TestPageArguments(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := labGate(ctx, t, labSources(), noAudit)
	fetch := itemFetcher(false, item("i1", 1))
	plain := lamassu.UnsafePlainCursors()

	for name, options := range map[string]lamassu.PageOptions{
		"no fetcher":         pageOptions(nil, plain, nil),
		"no cursor mode":     pageOptions(fetch, lamassu.CursorMode{}, nil),
		"after of no key":    pageOptions(fetch, plain, "i1"),
		"after of a bad key": pageOptions(fetch, plain, map[string]any{"id": 1}),
		"no view": {
			Views: lamassu.Views{Required: nil, Optional: nil}, Fetch: fetch, Cursor: plain, Limit: 1, After: nil,
			BatchSize: 0, MaxFetches: 1, Order: nil,
		},
	} {
		_, err := gate.Page(ctx, "item", options)
		expectKind(t, name, err, lamassu.KindUsage)
	}

	_, err := gate.Page(ctx, "nope", pageOptions(fetch, plain, nil))
	expectKind(t, "an unknown resource", err, lamassu.KindUsage)

	count := lamassu.CountOptions{
		Views: []string{"main"}, Fetch: fetch, Cursor: plain, After: nil, BatchSize: 0, MaxFetches: 1,
	}

	_, err = gate.CountVisible(ctx, "item", count)
	expectKind(t, "a count without a batch size", err, lamassu.KindUsage)

	// A page that fills at the last row of the end holds no next cursor
	options := pageOptions(itemFetcher(false, item("i1", 1), item("i2", 1)), plain, nil)
	options.Limit, options.BatchSize = 2, 3

	page, err := gate.Page(ctx, "item", options)
	if err != nil || len(page.Visible) != 2 || page.NextCursor != nil {
		t.Errorf("a page ending as it fills: %v, %v", page, err)
	}
}

func TestPageFailures(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	plain := lamassu.UnsafePlainCursors()
	run := func(sources lamassu.Sources, fetch lamassu.Fetcher) error {
		_, err := labGate(ctx, t, sources, noAudit).Page(ctx, "item", pageOptions(fetch, plain, nil))

		return err
	}

	failingTeams := labSources()
	failingTeams.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) { return nil, errApp }

	noLoad := labSources()
	noLoad.Resources["item"] = lamassu.ResourceSources{Load: nil, Facts: nil}

	invalidRows := labSources()
	invalidRows.Resources["item"] = lamassu.ResourceSources{Load: rowsOf(item("i1", "high")), Facts: nil}

	for name, test := range map[string]struct {
		sources lamassu.Sources
		fetch   lamassu.Fetcher
		kind    lamassu.Kind
	}{
		"an invalid row":        {labSources(), itemFetcher(false, item("i1", "high")), lamassu.KindRow},
		"an invalid key":        {labSources(), itemFetcher(true, map[string]any{"id": 1}), lamassu.KindLoader},
		"keys without a load":   {noLoad, itemFetcher(true, item("i1", 1)), lamassu.KindUsage},
		"keys of invalid rows":  {invalidRows, itemFetcher(true, item("i1", 1)), lamassu.KindLoader},
		"a fetcher's own error": {labSources(), failingFetcher, ""},
		"a scope's failed fact": {failingTeams, itemFetcher(false, item("i1", 1)), ""},
	} {
		err := run(test.sources, test.fetch)
		if test.kind == "" {
			if !errors.Is(err, errApp) {
				t.Errorf("%s: want the app's error, got %v", name, err)
			}

			continue
		}

		expectKind(t, name, err, test.kind)
	}
}

// exactPolicy has an exact view, of the items tagged with one of the viewer's teams.
const exactPolicy = `{
	"lamassu": "0.2", "subject": "string", "facts": [{"name": "teams", "type": "set<string>"}],
	"resources": {"item": {
		"key": ["id"], "columns": {"id": "string", "tags": "set<string>"}, "immutable": [], "facts": [], "code": [],
		"views": {"main": {
			"columns": ["id"], "deny": [], "boundary": [],
			"allow": [{"name": "tagged", "condition": {"intersects": [{"column": "tags"}, {"fact": "teams"}]}}]
		}}
	}}
}`

func exactGate(t *testing.T, teams lamassu.FactLoader) *lamassu.Gate {
	t.Helper()

	policy, err := lamassu.ParsePolicy([]byte(exactPolicy), nil)
	if err != nil {
		t.Fatal(err)
	}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{
			Facts: map[string]lamassu.FactLoader{"teams": teams}, Resources: nil,
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

func TestScopeAndCountFailures(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := exactGate(t, fact([]any{"red"}))
	countOne := func(context.Context, lamassu.Scope) (int, error) { return 1, nil }

	_, err := gate.Scope(ctx, "nope", []string{"main"})
	expectKind(t, "the scope of an unknown resource", err, lamassu.KindUsage)

	_, err = gate.Scope(ctx, "item", nil)
	expectKind(t, "the scope of no view", err, lamassu.KindUsage)

	_, err = gate.CountExact(ctx, "nope", []string{"main"}, countOne)
	expectKind(t, "a count of an unknown resource", err, lamassu.KindUsage)

	_, err = gate.CountExact(ctx, "item", nil, countOne)
	expectKind(t, "a count of no view", err, lamassu.KindUsage)

	if count, err := gate.CountExact(ctx, "item", []string{"main"}, countOne); err != nil || count != 1 {
		t.Errorf("an exact count: %d, %v", count, err)
	}

	_, err = gate.CountExact(ctx, "item", []string{"main"}, func(context.Context, lamassu.Scope) (int, error) {
		return 0, errApp
	})
	if !errors.Is(err, errApp) {
		t.Errorf("a count's error fails the call unchanged: %v", err)
	}

	failing := exactGate(t, func(context.Context, lamassu.LoaderContext) (any, error) { return nil, errApp })

	if _, err := failing.Scope(ctx, "item", []string{"main"}); !errors.Is(err, errApp) {
		t.Errorf("a scope's failed fact: %v", err)
	}

	if _, err := failing.CountExact(ctx, "item", []string{"main"}, countOne); !errors.Is(err, errApp) {
		t.Errorf("a count's failed fact: %v", err)
	}
}

func TestUncheckedAggregates(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	run := func(context.Context) (int, error) { return 42, nil }

	_, err := lamassu.UnsafeUncheckedAggregate(ctx, labGate(ctx, t, labSources(), noAudit), "nope", "totals", run)
	expectKind(t, "an aggregate of an unknown resource", err, lamassu.KindUsage)

	refusing := labGate(ctx, t, labSources(), func(context.Context, lamassu.AuditEntry) error { return errApp })
	if _, err := lamassu.UnsafeUncheckedAggregate(ctx, refusing, "item", "totals", run); !errors.Is(err, errApp) {
		t.Errorf("a sink refusing an aggregate fails it: %v", err)
	}
}

func TestScopeMarshalling(t *testing.T) {
	t.Parallel()

	unwritable := lamassu.Filter{
		Op: "eq", Value: false, Parts: nil, Fact: "", View: "", Via: nil, Where: nil,
		Terms: []lamassu.Term{{Kind: "value", Name: "", Value: make(chan int)}, {Kind: "column", Name: "a", Value: nil}},
	}
	if _, err := json.Marshal(unwritable); err == nil {
		t.Error("a filter of no JSON value can't be written")
	}
}

func TestCandidatesRead(t *testing.T) {
	t.Parallel()

	rows := []map[string]any{{"id": "i1", "tags": []string{"a"}}}

	read, isRows := lamassu.RowCandidates(rows).Rows()
	if _, isKeys := lamassu.RowCandidates(rows).Keys(); !isRows || isKeys || !reflect.DeepEqual(read, rows) {
		t.Errorf("row candidates read as %v, %v, %v", read, isRows, isKeys)
	}

	keys, isKeys := lamassu.KeyCandidates(rows).Keys()
	if _, isRows := lamassu.KeyCandidates(rows).Rows(); !isKeys || isRows || !reflect.DeepEqual(keys, rows) {
		t.Errorf("key candidates read as %v, %v, %v", keys, isKeys, isRows)
	}

	read[0]["id"] = "changed"
	keys[0]["tags"].([]string)[0] = "changed" //nolint:forcetypeassert // The row above holds a []string

	if !reflect.DeepEqual(rows, []map[string]any{{"id": "i1", "tags": []string{"a"}}}) {
		t.Errorf("a change reached the candidates: %v", rows)
	}

	if empty, isRows := (lamassu.Candidates{}).Rows(); !isRows || len(empty) != 0 {
		t.Errorf("no candidates read as %v, %v", empty, isRows)
	}
}

// TestCountVisibleWalksPastDeniedRows counts with denied rows first, between batches and throughout: a count has no
// limit, so it walks to the end or until its fetches run out, whatever it has counted.
func TestCountVisibleWalksPastDeniedRows(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	gate := labGate(ctx, t, labSources(), noAudit)
	denied := func(id string) map[string]any {
		row := item(id, 1)
		row["tags"] = []any{"b"}

		return row
	}
	rows := []map[string]any{denied("d0"), item("i1", 1), item("i2", 1), item("i3", 1), denied("d4"), item("i5", 1)}

	for name, test := range map[string]struct {
		rows       []map[string]any
		batchSize  int
		maxFetches int
		count      int
		next       any
	}{
		"to the end":                 {rows: rows, batchSize: 2, maxFetches: 10, count: 4, next: nil},
		"every row denied":           {rows: rows[4:5], batchSize: 2, maxFetches: 10, count: 0, next: nil},
		"out of fetches":             {rows: rows, batchSize: 2, maxFetches: 2, count: 3, next: map[string]any{"id": "i3"}},
		"out of fetches, all denied": {rows: rows, batchSize: 1, maxFetches: 1, count: 0, next: map[string]any{"id": "d0"}},
	} {
		result, err := gate.CountVisible(ctx, "item", lamassu.CountOptions{
			Views: []string{"main"}, Fetch: itemFetcher(false, test.rows...), Cursor: lamassu.UnsafePlainCursors(),
			After: nil, BatchSize: test.batchSize, MaxFetches: test.maxFetches,
		})
		if err != nil || result.Count != test.count || !reflect.DeepEqual(result.NextCursor, test.next) {
			t.Errorf("%s: counted %d, next %v (%v), not %d, %v", name, result.Count, result.NextCursor, err, test.count,
				test.next)
		}
	}
}
