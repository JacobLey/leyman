//nolint:wrapcheck // The tests check the gate's own errors, which their helpers hand back
package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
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
	"lamassu": "0.3", "subject": "string", "facts": [{"name": "teams", "type": "set<string>"}],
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

	_, err = gate.CountExact(ctx, "item", []string{"main"}, nil)
	expectKind(t, "no count function", err, lamassu.KindUsage)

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

// threeFactsPolicy has a view whose rules read three viewer facts, in an order other than the policy's.
const threeFactsPolicy = `{
	"lamassu": "0.3", "subject": "string",
	"facts": [{"name": "zeta", "type": "boolean"}, {"name": "alpha", "type": "boolean"}, {"name": "mid", "type": "boolean"}],
	"resources": {"item": {
		"key": ["id"], "columns": {"id": "string"}, "immutable": [], "facts": [], "code": [],
		"views": {"main": {
			"columns": ["id"], "deny": [], "boundary": [],
			"allow": [
				{"name": "mid", "condition": {"eq": [{"fact": "mid"}, {"literal": true}]}},
				{"name": "alpha", "condition": {"eq": [{"fact": "alpha"}, {"literal": true}]}},
				{"name": "zeta", "condition": {"eq": [{"fact": "zeta"}, {"literal": true}]}}
			]
		}}
	}}
}`

// factLoads records the viewer facts a gate's loaders are asked for, and how many are in flight.
type factLoads struct {
	guard    sync.Mutex
	asked    []string
	inFlight int
	most     int
}

// Asked returns the facts asked for, in the order their loaders were entered.
func (loads *factLoads) Asked() []string {
	loads.guard.Lock()
	defer loads.guard.Unlock()

	return slices.Clone(loads.asked)
}

// Most returns the most loaders that were running at once.
func (loads *factLoads) Most() int {
	loads.guard.Lock()
	defer loads.guard.Unlock()

	return loads.most
}

// enter records that the loader of a fact was entered.
func (loads *factLoads) enter(name string) {
	loads.guard.Lock()
	defer loads.guard.Unlock()

	loads.asked = append(loads.asked, name)
	loads.inFlight++
	loads.most = max(loads.most, loads.inFlight)
}

// leave records that a loader returned.
func (loads *factLoads) leave() {
	loads.guard.Lock()
	defer loads.guard.Unlock()

	loads.inFlight--
}

// threeFactsGate is a gate over threeFactsPolicy with the given LoadConcurrency, whose loaders record the facts asked
// for and, once answer returns for one, answer false or fail with the error it returned.
func threeFactsGate(t *testing.T, concurrency int, answer func(ctx context.Context, name string) error) (
	*lamassu.Gate, *factLoads,
) {
	t.Helper()

	policy, err := lamassu.ParsePolicy([]byte(threeFactsPolicy), nil)
	if err != nil {
		t.Fatal(err)
	}

	loads := &factLoads{guard: sync.Mutex{}, asked: nil, inFlight: 0, most: 0}

	loaders := map[string]lamassu.FactLoader{}
	for _, name := range threeFactNames() {
		loaders[name] = func(ctx context.Context, _ lamassu.LoaderContext) (any, error) {
			loads.enter(name)
			defer loads.leave()

			if err := answer(ctx, name); err != nil {
				return nil, err
			}

			return false, nil
		}
	}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Audit: noAudit,
		Sources: lamassu.Sources{Facts: loaders, Resources: nil}, LoadConcurrency: concurrency,
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate, loads
}

// threeFactNames returns threeFactsPolicy's facts, in the policy's order.
func threeFactNames() []string {
	return []string{"zeta", "alpha", "mid"}
}

var (
	errZeta  = errors.New("zeta failed")
	errAlpha = errors.New("alpha failed")
	errMid   = errors.New("mid failed")
)

// scopeMain derives threeFactsPolicy's scope of its one view.
func scopeMain(ctx context.Context, gate *lamassu.Gate) error {
	_, err := gate.Scope(ctx, "item", []string{"main"})

	return err
}

func TestAScopeAsksEveryViewerFact(t *testing.T) {
	t.Parallel()

	all := threeFactNames()

	for _, concurrency := range []int{0, 1, 2, len(all)} {
		for name, test := range map[string]struct {
			failures map[string]error
			want     error
		}{
			"none fails":         {nil, nil},
			"the first fails":    {map[string]error{"zeta": errZeta}, errZeta},
			"a middle one fails": {map[string]error{"alpha": errAlpha}, errAlpha},
			"two fail":           {map[string]error{"alpha": errAlpha, "mid": errMid}, errAlpha},
		} {
			label := fmt.Sprintf("%s, %d at once", name, concurrency)
			gate, loads := threeFactsGate(t, concurrency, func(_ context.Context, name string) error { return test.failures[name] })

			if err := scopeMain(t.Context(), gate); !errors.Is(err, test.want) {
				t.Errorf("%s: want the first failure in the policy's order, %v, got %v", label, test.want, err)
			}

			// Every fact is asked, whichever fails: one at a time in the policy's order, and otherwise in any order,
			// since loaders started in order may be entered in another
			asked := loads.Asked()
			if concurrency > 1 {
				slices.SortFunc(asked, func(left, right string) int {
					return slices.Index(all, left) - slices.Index(all, right)
				})
			}

			if !slices.Equal(asked, all) {
				t.Errorf("%s: asked %v, want %v", label, asked, all)
			}

			// A failed load fails the next call too, without asking again
			if err := scopeMain(t.Context(), gate); !errors.Is(err, test.want) {
				t.Errorf("%s: the second call: want %v, got %v", label, test.want, err)
			}

			if got := loads.Asked(); len(got) != len(all) {
				t.Errorf("%s: the second call asked again: %v", label, got)
			}
		}
	}
}

func TestANegativeLoadConcurrencyIsAUsageError(t *testing.T) {
	t.Parallel()

	policy, err := lamassu.ParsePolicy([]byte(threeFactsPolicy), nil)
	if err != nil {
		t.Fatal(err)
	}

	_, err = lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Audit: noAudit,
		Sources: lamassu.Sources{Facts: nil, Resources: nil}, LoadConcurrency: -1,
	})
	expectKind(t, "a negative load concurrency", err, lamassu.KindUsage)
}

func TestAScopeLoadsOneAtATimeByDefault(t *testing.T) {
	t.Parallel()

	// Zero is the default, 1
	for _, concurrency := range []int{0, 1} {
		gate, loads := threeFactsGate(t, concurrency, func(context.Context, string) error { return nil })

		if err := scopeMain(t.Context(), gate); err != nil {
			t.Fatal(err)
		}

		if most := loads.Most(); most != 1 {
			t.Errorf("%d at once: %d loaders ran at once", concurrency, most)
		}
	}
}

// heldFacts is a gate over threeFactsPolicy whose loaders each report on started that they were entered, then wait
// for their channel in release to close.
func heldFacts(t *testing.T, concurrency int) (*lamassu.Gate, *factLoads, <-chan string, map[string]chan struct{}) {
	t.Helper()

	all := threeFactNames()

	started := make(chan string, len(all))
	release := map[string]chan struct{}{}

	for _, name := range all {
		release[name] = make(chan struct{})
	}

	gate, loads := threeFactsGate(t, concurrency, func(_ context.Context, name string) error {
		started <- name

		<-release[name]

		return nil
	})

	return gate, loads, started, release
}

// scopeLater derives threeFactsPolicy's scope of its one view in a goroutine of its own, and sends its error once done.
func scopeLater(ctx context.Context, gate *lamassu.Gate) <-chan error {
	done := make(chan error, 1)

	go func() { done <- scopeMain(ctx, gate) }()

	return done
}

func TestAScopeLoadsUpToLoadConcurrencyAtOnce(t *testing.T) {
	t.Parallel()

	gate, loads, started, release := heldFacts(t, 2)
	done := scopeLater(t.Context(), gate)

	// The first two in the policy's order are in flight together, and the third waits for one of them
	if first := []string{<-started, <-started}; !slices.Contains(first, "zeta") || !slices.Contains(first, "alpha") {
		t.Errorf("started %v first, want zeta and alpha", first)
	}

	close(release["zeta"])

	// The third starts while alpha is still in flight: a sliding window, not batches
	if third := <-started; third != "mid" {
		t.Errorf("started %s third, want mid", third)
	}

	close(release["alpha"])
	close(release["mid"])

	if err := <-done; err != nil {
		t.Fatal(err)
	}

	if most := loads.Most(); most != 2 {
		t.Errorf("%d loaders ran at once, want 2", most)
	}
}

func TestAScopeLoadsEveryFactAtOnceBelowItsLimit(t *testing.T) {
	t.Parallel()

	all := threeFactNames()

	for _, concurrency := range []int{len(all), 100} {
		gate, loads, started, release := heldFacts(t, concurrency)
		done := scopeLater(t.Context(), gate)

		// Every loader is entered before any is released
		for range all {
			<-started
		}

		for _, name := range all {
			close(release[name])
		}

		if err := <-done; err != nil {
			t.Fatal(err)
		}

		if most := loads.Most(); most != len(all) {
			t.Errorf("%d at once: %d loaders ran at once", concurrency, most)
		}
	}
}

func TestAScopeFailsWithTheFirstFailureInOrderNotInTime(t *testing.T) {
	t.Parallel()

	all := threeFactNames()

	for _, concurrency := range []int{2, len(all)} {
		// alpha fails only once mid has failed
		midFailed := make(chan struct{})
		gate, loads := threeFactsGate(t, concurrency, func(_ context.Context, name string) error {
			switch name {
			case "alpha":
				<-midFailed

				return errAlpha
			case "mid":
				close(midFailed)

				return errMid
			default:
				return nil
			}
		})

		if err := scopeMain(t.Context(), gate); !errors.Is(err, errAlpha) {
			t.Errorf("%d at once: want alpha's failure, got %v", concurrency, err)
		}

		if asked := loads.Asked(); len(asked) != len(all) {
			t.Errorf("%d at once: asked %v", concurrency, asked)
		}
	}
}

func TestAScopeStopsWhenItsContextEnds(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	// The first loader ends the call's context, and fails: the scope returns without asking the rest
	gate, loads := threeFactsGate(t, 0, func(_ context.Context, name string) error {
		if name == "zeta" {
			cancel()

			return errApp
		}

		return nil
	})

	if err := scopeMain(ctx, gate); err == nil {
		t.Error("a scope whose context ended succeeded")
	}

	if got := loads.Asked(); !slices.Equal(got, []string{"zeta"}) {
		t.Errorf("a scope whose context ended asked %v", got)
	}
}

func TestAScopeLoadingTogetherStopsWhenItsContextEnds(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	// The first loader ends the call's context, and fails: the scope returns once alpha's loader has, which its own
	// context ending stops, and without starting mid
	var alphaReturned atomic.Bool

	gate, loads := threeFactsGate(t, 2, func(ctx context.Context, name string) error {
		switch name {
		case "zeta":
			cancel()

			return errApp
		case "alpha":
			<-ctx.Done()
			alphaReturned.Store(true)

			return ctx.Err() //nolint:wrapcheck // A loader's own error
		default:
			return nil
		}
	})

	if err := scopeMain(ctx, gate); !errors.Is(err, context.Canceled) {
		t.Errorf("a scope whose context ended: %v", err)
	}

	asked := loads.Asked()
	if slices.Contains(asked, "mid") {
		t.Errorf("a scope whose context ended asked %v", asked)
	}

	if slices.Contains(asked, "alpha") && !alphaReturned.Load() {
		t.Error("the scope returned before alpha's loader did")
	}
}

// TestAPanicAmongLoadsTogetherReachesTheCall panics in one of the loaders a scope runs together: the call panics, once
// the others have settled, where an app's recovery middleware can catch it.
func TestAPanicAmongLoadsTogetherReachesTheCall(t *testing.T) {
	t.Parallel()

	gate, loads := threeFactsGate(t, 3, func(_ context.Context, name string) error {
		if name == "alpha" {
			panic(errApp)
		}

		return nil
	})

	defer func() {
		if recovered, _ := recover().(error); !errors.Is(recovered, errApp) {
			t.Errorf("the call panicked with %v", recovered)
		}

		if asked := loads.Asked(); len(asked) != 3 {
			t.Errorf("asked %v", asked)
		}
	}()

	_ = scopeMain(t.Context(), gate) // It panics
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

// scriptedFetcher hands out its batches in turn, as rows or keys, then its last batch again and again, recording the
// position each fetch was asked to come after.
func scriptedFetcher(byKeys bool, afters *[]map[string]any, batches ...[]map[string]any) lamassu.Fetcher {
	fetches := 0

	return func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		*afters = append(*afters, request.After)
		batch := batches[min(fetches, len(batches)-1)]
		fetches++

		if byKeys {
			return lamassu.KeyCandidates(batch), nil
		}

		return lamassu.RowCandidates(batch), nil
	}
}

// byLevel orders items by level, nulls last.
func byLevel() []lamassu.PageOrder {
	return []lamassu.PageOrder{{Column: "level", Direction: lamassu.Asc, Nulls: lamassu.NullsLast}}
}

func itemIDs(rows []map[string]any) []any {
	ids := make([]any, len(rows))
	for index, row := range rows {
		ids[index] = row["id"]
	}

	return ids
}

// TestARepeatedPositionFailsBeforeGating hands a walk a key again at a position it had, beside a new one: the call
// fails with a loader error before anything of that batch is loaded.
func TestARepeatedPositionFailsBeforeGating(t *testing.T) {
	t.Parallel()

	for _, byKeys := range []bool{false, true} {
		var loads []any

		logged := func(load lamassu.BatchLoader) lamassu.BatchLoader {
			return func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer,
				error,
			) {
				loads = append(loads, itemIDs(keys))

				return load(ctx, loader, keys)
			}
		}
		sources := labSources()
		sources.Resources["item"] = lamassu.ResourceSources{
			Load: logged(rowsOf(item("i1", 1), item("i2", 1), item("i3", 1))),
			Facts: map[string]lamassu.BatchLoader{"labels": logged(func(
				_ context.Context, _ lamassu.LoaderContext, keys []map[string]any,
			) ([]lamassu.Answer, error) {
				answers := make([]lamassu.Answer, len(keys))
				for index := range keys {
					answers[index] = lamassu.AnswerOf([]any{"a"})
				}

				return answers, nil
			})},
		}

		var afters []map[string]any

		options := pageOptions(scriptedFetcher(byKeys, &afters, []map[string]any{item("i1", 1), item("i2", 1)},
			[]map[string]any{item("i3", 1), item("i1", 1)}), lamassu.UnsafePlainCursors(), nil)
		options.Views = lamassu.Views{Required: []string{"owned"}, Optional: nil}
		options.Limit, options.BatchSize = 10, 2

		_, err := labGate(t.Context(), t, sources, noAudit).Page(t.Context(), "item", options)
		expectKind(t, "a repeated key", err, lamassu.KindLoader)

		if err == nil || !strings.Contains(err.Error(), `returned the key {"id":"i1"} again at a position it had`) {
			t.Errorf("the error: %v", err)
		}

		// The first batch loads its labels (after its rows, by key); the second, holding i3, loads nothing
		want := []any{[]any{"i1", "i2"}}
		if byKeys {
			want = append(want, []any{"i1", "i2"})
		}

		if !reflect.DeepEqual(loads, want) {
			t.Errorf("by keys %v: loaded %v, not %v", byKeys, loads, want)
		}
	}
}

// TestAMovedRowIsSkipped hands an ordered walk a key again at another position, as when a row's order values change
// between fetches: it isn't gated or returned again, but the walk goes on from its new position.
func TestAMovedRowIsSkipped(t *testing.T) {
	t.Parallel()

	for _, byKeys := range []bool{false, true} {
		sources := labSources()
		sources.Resources["item"] = lamassu.ResourceSources{
			Load: rowsOf(item("i1", 1), item("i2", 2), item("i3", 4)), Facts: nil,
		}

		var afters []map[string]any

		options := pageOptions(scriptedFetcher(byKeys, &afters, []map[string]any{item("i1", 1), item("i2", 2)},
			[]map[string]any{item("i3", 4), item("i1", 5)}, []map[string]any{}), lamassu.UnsafePlainCursors(), nil)
		options.Limit, options.BatchSize, options.MaxFetches, options.Order = 10, 2, 3, byLevel()

		page, err := labGate(t.Context(), t, sources, noAudit).Page(t.Context(), "item", options)
		if err != nil || !reflect.DeepEqual(itemIDs(page.Visible), []any{"i1", "i2", "i3"}) || page.NextCursor != nil {
			t.Errorf("by keys %v: %v, %v", byKeys, page, err)
		}

		// The third fetch comes after the moved row's new position
		if want := map[string]any{"id": "i1", "level": int64(5)}; len(afters) != 3 || !reflect.DeepEqual(afters[2], want) {
			t.Errorf("by keys %v: fetched after %v", byKeys, afters)
		}

		// Out of fetches at the moved row, the next cursor is its position
		options.Fetch = scriptedFetcher(byKeys, &afters, []map[string]any{item("i1", 1), item("i2", 2)},
			[]map[string]any{item("i3", 4), item("i1", 5)})
		options.MaxFetches = 2

		page, err = labGate(t.Context(), t, sources, noAudit).Page(t.Context(), "item", options)
		if err != nil || !reflect.DeepEqual(page.NextCursor, map[string]any{"id": "i1", "level": int64(5)}) {
			t.Errorf("by keys %v, out of fetches: %v, %v", byKeys, page, err)
		}
	}
}

// TestAStuckFetcherFailsAtAMovedRow has a fetcher return a moved row at its new position again and again: the second
// time is a position the walk had, so it fails rather than running to MaxFetches.
func TestAStuckFetcherFailsAtAMovedRow(t *testing.T) {
	t.Parallel()

	var afters []map[string]any

	options := pageOptions(scriptedFetcher(false, &afters, []map[string]any{item("i1", 1)},
		[]map[string]any{item("i1", 5)}), lamassu.UnsafePlainCursors(), nil)
	options.Limit, options.BatchSize, options.MaxFetches, options.Order = 10, 1, 10, byLevel()

	_, err := labGate(t.Context(), t, labSources(), noAudit).Page(t.Context(), "item", options)
	expectKind(t, "a stuck fetcher", err, lamassu.KindLoader)

	if len(afters) != 3 {
		t.Errorf("fetched %d times", len(afters))
	}
}
