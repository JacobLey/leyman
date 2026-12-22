package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// Concurrency is tested under the race detector (go-test runs with -race): one gate used from many goroutines decides
// as gates of their own do, and applies an approval once.

// batchLoader is a row fact loader, or a row loader, by what it answers a key with.
type batchLoader[A any] = func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]A, error)

// pausing waits a moment before each load, so calls sharing a gate interleave their loads.
func pausing[A any](load batchLoader[A]) batchLoader[A] {
	return func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]A, error) {
		time.Sleep(time.Duration(rand.IntN(200)) * time.Microsecond) //nolint:gosec // A jitter, not a secret

		return load(ctx, loader, keys)
	}
}

func hashOf(key map[string]any) int {
	id, _ := key["id"].(string)
	sum := 0

	for _, char := range id {
		sum = sum*31 + int(char)
	}

	return sum
}

// pausingGate is a gate on benchPolicy whose loaders pause, and whose documents are now and then shared with ada, or
// held.
func pausingGate(t *testing.T, principal lamassu.Principal, byID map[any]map[string]any) *lamassu.Gate {
	t.Helper()

	shared := func(key map[string]any) any {
		if hashOf(key)%7 == 0 {
			return []any{"ada"}
		}

		return []any{}
	}

	gate, err := lamassu.NewGate(t.Context(), benchPolicy(t), lamassu.GateOptions{
		Principal: principal, Now: time.UnixMilli(1), Audit: noAudit,
		Sources: lamassu.Sources{
			Facts: map[string]lamassu.FactLoader{"teams": fact([]any{"even"})},
			Resources: map[string]lamassu.ResourceSources{
				"folder": {Load: pausing(loadEach(folderOf)), Facts: nil},
				"doc": {
					Load: pausing(loadEach(func(key map[string]any) map[string]any { return byID[key["id"]] })),
					Facts: map[string]lamassu.RowFactLoader{
						"shared": pausing(answerEach(shared)),
						"hold":   pausing(answerEach(func(key map[string]any) any { return hashOf(key)%11 == 0 })),
					},
				},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

// readCalls are the read calls on a slice of rows, each returning what it decided.
func readCalls(ctx context.Context) []func(gate *lamassu.Gate, rows []map[string]any) (any, error) {
	card := lamassu.Views{Required: []string{"card"}, Optional: nil}

	return []func(gate *lamassu.Gate, rows []map[string]any) (any, error){
		func(gate *lamassu.Gate, rows []map[string]any) (any, error) {
			return gate.Filter(ctx, "doc", rows, card)
		},
		func(gate *lamassu.Gate, rows []map[string]any) (any, error) {
			return gate.Explain(ctx, "doc", rows, card)
		},
		func(gate *lamassu.Gate, rows []map[string]any) (any, error) {
			return gate.Read(ctx, "doc", map[string]any{"id": rows[0]["id"]}, card)
		},
		func(gate *lamassu.Gate, rows []map[string]any) (any, error) {
			return gate.FromKeys(ctx, "doc", rows, card, lamassu.KeysFilter)
		},
	}
}

func decidedText(t *testing.T, value any, err error) string {
	t.Helper()

	if err != nil {
		t.Error(err)
	}

	data, err := json.Marshal(value)
	if err != nil {
		t.Error(err)
	}

	return string(data)
}

func TestASharedGateDecidesAsGatesOfTheirOwn(t *testing.T) {
	t.Parallel()

	docs := benchDocs(400, false)
	byID := indexByID(docs)
	calls := readCalls(t.Context())

	for _, principal := range []lamassu.Principal{
		lamassu.User{ID: "ada"},
		lamassu.Delegated{User: "ada", Agent: "helper", Scope: []string{"doc.card"}},
		lamassu.Delegated{User: "ada", Agent: "helper", Scope: []string{"doc.card", "folder.card"}},
	} {
		shared := pausingGate(t, principal, byID)

		var group sync.WaitGroup

		for worker := range 16 {
			group.Go(func() {
				random := rand.New(rand.NewPCG(uint64(worker), 3)) //nolint:gosec // Picks test cases, not secrets

				for range 20 {
					start := random.IntN(len(docs) - 50)
					rows := docs[start : start+1+random.IntN(49)]
					call := calls[random.IntN(len(calls))]

					got, err := call(shared, rows)
					want, wantErr := call(pausingGate(t, principal, byID), rows)

					if decidedText(t, got, err) != decidedText(t, want, wantErr) {
						t.Errorf("a shared gate decided\n%v\nand a gate of its own\n%v", got, want)
					}
				}
			})
		}

		group.Wait()
	}
}

// TestAnApprovalAppliesOnce applies one approval from many goroutines: the applier runs once, and every other call
// fails.
func TestAnApprovalAppliesOnce(t *testing.T) {
	t.Parallel()

	remove := lamassu.WriteRequest{
		Op: lamassu.OpDelete, Row: nil, Key: map[string]any{"id": "n1"}, Patch: nil, Views: nil, Optional: nil,
		OnConflict: nil,
	}

	for range 50 {
		gate := notesGate(t, notesLoader(storedNotes()))

		decided, err := gate.Authorize(t.Context(), "note", remove)
		if err != nil {
			t.Fatal(err)
		}

		var applied, refused atomic.Int64

		var group sync.WaitGroup

		for range 8 {
			group.Go(func() {
				_, err := gate.Apply(t.Context(), decided.Approval, func(_ context.Context, write lamassu.ApplierInput) (
					[]map[string]any, error,
				) {
					applied.Add(1)

					return []map[string]any{write.Rows[0].Before}, nil
				})
				if err != nil {
					refused.Add(1)
				}
			})
		}

		group.Wait()

		if applied.Load() != 1 || refused.Load() != 7 {
			t.Fatalf("applied %d times and refused %d", applied.Load(), refused.Load())
		}
	}
}

// countingSink is a sink safe for concurrent use, as AuditSink requires: it counts each entry it receives, by its
// JSON.
type countingSink struct {
	lock     sync.Mutex
	received map[string]int
}

func (s *countingSink) write(_ context.Context, entry lamassu.AuditEntry) error {
	data, err := json.Marshal(entry)
	if err != nil {
		return fmt.Errorf("writing an entry: %w", err)
	}

	s.lock.Lock()
	defer s.lock.Unlock()

	s.received[string(data)]++

	return nil
}

// count is how many times an entry arrived.
func (s *countingSink) count(t *testing.T, entry map[string]any) int {
	t.Helper()

	s.lock.Lock()
	defer s.lock.Unlock()

	return s.received[entryText(t, entry)]
}

// take checks an entry arrived exactly once, and forgets it.
func (s *countingSink) take(t *testing.T, entry map[string]any) {
	t.Helper()

	s.lock.Lock()
	defer s.lock.Unlock()

	text := entryText(t, entry)
	if count := s.received[text]; count != 1 {
		t.Errorf("%s arrived %d times", text, count)
	}

	delete(s.received, text)
}

func entryText(t *testing.T, entry map[string]any) string {
	t.Helper()

	data, err := json.Marshal(entry)
	if err != nil {
		t.Fatal(err)
	}

	return string(data)
}

// TestConcurrentCallsShareTheSink runs calls on one gate at the same time through a sink that is safe for concurrent
// use: every entry arrives exactly once.
func TestConcurrentCallsShareTheSink(t *testing.T) {
	t.Parallel()

	sink := &countingSink{lock: sync.Mutex{}, received: map[string]int{}}
	gate := labGate(t.Context(), t, labSources(), sink.write)
	quick := lamassu.Views{Required: []string{"quick"}, Optional: nil}
	calls := 16

	var group sync.WaitGroup

	for call := range calls {
		reason := fmt.Sprintf("i%d", call)
		rows := []map[string]any{item(reason, 1)}

		group.Go(func() {
			if _, err := gate.Filter(t.Context(), "item", rows, quick); err != nil {
				t.Error(err)
			}
		})
		group.Go(func() {
			if _, err := gate.UnsafeBypass(t.Context(), "item", rows, reason); err != nil {
				t.Error(err)
			}
		})
	}

	group.Wait()

	principal := map[string]any{"kind": "user", "id": "ada"}

	for call := range calls {
		reason := fmt.Sprintf("i%d", call)
		keys := []any{map[string]any{"id": reason}}

		sink.take(t, map[string]any{
			"kind": "code-rule", "principal": principal, "resource": "item", "rule": "quick", "keys": keys, "now": 100,
		})
		sink.take(t, map[string]any{
			"kind": "bypass", "principal": principal, "resource": "item", "keys": keys, "reason": reason, "now": 100,
		})
	}

	if len(sink.received) > 0 {
		t.Errorf("unexpected entries: %v", sink.received)
	}
}

// watchedContext signals waiting the first time a call asks for its Done channel, which a call does when it starts
// waiting on another call.
type watchedContext struct {
	context.Context //nolint:containedctx // It wraps the call's context, to see when the call waits on it

	once    sync.Once
	waiting chan struct{}
}

func watched(ctx context.Context) *watchedContext {
	return &watchedContext{Context: ctx, once: sync.Once{}, waiting: make(chan struct{})}
}

func (c *watchedContext) Done() <-chan struct{} {
	c.once.Do(func() { close(c.waiting) })

	return c.Context.Done()
}

// delegating is a gate on labPolicy whose folder.main code rule and folder loader are the test's, for item.inFolder
// to delegate to, with a sink counting what it receives.
func delegating(t *testing.T, audited lamassu.CodeRule, load lamassu.RowLoader) (*lamassu.Gate, *countingSink) {
	t.Helper()

	code := labCode()
	code["folder"]["audited"] = audited

	policy, err := lamassu.ParsePolicy([]byte(labPolicy), code)
	if err != nil {
		t.Fatal(err)
	}

	sources := labSources()
	sources.Resources["folder"] = lamassu.ResourceSources{Load: load, Facts: nil}
	sink := &countingSink{lock: sync.Mutex{}, received: map[string]int{}}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(100), Sources: sources, Audit: sink.write,
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate, sink
}

// inFolder filters item i1, in folder f1, by item.inFolder, which delegates to folder.main.
func inFolder(ctx context.Context, gate *lamassu.Gate) (lamassu.FilterResult, error) {
	//nolint:wrapcheck // The tests check the gate's own errors
	return gate.Filter(ctx, "item", []map[string]any{item("i1", 1)}, lamassu.Views{
		Required: []string{"inFolder"}, Optional: nil,
	})
}

var errNotVisible = errors.New("item i1 isn't visible")

// visibleInFolder is inFolder's error, or errNotVisible when it doesn't find i1 visible.
func visibleInFolder(ctx context.Context, gate *lamassu.Gate) error {
	result, err := inFolder(ctx, gate)
	if err == nil && len(result.Visible) != 1 {
		return errNotVisible
	}

	return err
}

// auditedEntry is the entry of folder.main's code rule run for f1.
func auditedEntry() map[string]any {
	return map[string]any{
		"kind": "code-rule", "principal": map[string]any{"kind": "user", "id": "ada"}, "resource": "folder",
		"rule": "audited", "keys": []any{map[string]any{"id": "f1"}}, "now": 100,
	}
}

// blockingRule is a code rule whose first run waits for release, then answers with err; later runs answer at once.
func blockingRule(started, release chan struct{}, runs *atomic.Int64, err error) lamassu.CodeRule {
	return func(map[string]any, map[string]any, lamassu.RuleContext) (bool, error) {
		if runs.Add(1) == 1 {
			close(started)
			<-release
		}

		return false, err
	}
}

// TestADelegationIsDecidedOnce has a call wait for the standing another call is deciding: the code rule runs once,
// audited once, by the call that ran it, and both calls read the standing.
func TestADelegationIsDecidedOnce(t *testing.T) {
	t.Parallel()

	started, release := make(chan struct{}), make(chan struct{})

	var runs atomic.Int64

	gate, sink := delegating(t, blockingRule(started, release, &runs, nil), rowsOf(map[string]any{
		"id": "f1", "ownerId": "ada",
	}))

	var group sync.WaitGroup

	for range 2 {
		ctx := watched(t.Context())

		group.Go(func() {
			if err := visibleInFolder(ctx, gate); err != nil {
				t.Errorf("a call: %v", err)
			}
		})

		// The first call is deciding the standing; the second starts waiting on it
		select {
		case <-started:
		case <-ctx.waiting:
		}
	}

	close(release)
	group.Wait()

	if runs.Load() != 1 {
		t.Errorf("the code rule ran %d times", runs.Load())
	}

	sink.take(t, auditedEntry())

	if len(sink.received) > 0 {
		t.Errorf("unexpected entries: %v", sink.received)
	}

	// A later call reads the memoized standing
	if err := visibleInFolder(t.Context(), gate); err != nil || runs.Load() != 1 {
		t.Errorf("a later call: %v, %d runs", err, runs.Load())
	}
}

// TestACallStopsWaitingOnAStanding cancels a call waiting on a standing another call is deciding.
func TestACallStopsWaitingOnAStanding(t *testing.T) {
	t.Parallel()

	started, release := make(chan struct{}), make(chan struct{})

	var runs atomic.Int64

	gate, _ := delegating(t, blockingRule(started, release, &runs, nil), rowsOf(map[string]any{
		"id": "f1", "ownerId": "ada",
	}))
	first := make(chan error, 1)

	go func() {
		_, err := inFolder(t.Context(), gate)
		first <- err
	}()

	<-started

	cancelled, cancel := context.WithCancel(t.Context())
	ctx := watched(cancelled)

	go func() {
		<-ctx.waiting
		cancel()
	}()

	if _, err := inFolder(ctx, gate); !errors.Is(err, context.Canceled) {
		t.Errorf("the waiting call: %v", err)
	}

	close(release)

	if err := <-first; err != nil || runs.Load() != 1 {
		t.Errorf("the deciding call: %v, %d runs", err, runs.Load())
	}
}

// TestACancelledStandingIsDecidedAgain cancels the call deciding a standing, while it loads the target row and
// another call waits on the standing: the waiting call doesn't inherit the cancellation, but loads the row and decides
// the standing itself, and audits the run.
func TestACancelledStandingIsDecidedAgain(t *testing.T) {
	t.Parallel()

	loading := make(chan struct{})

	var asked, runs atomic.Int64

	released := make(chan struct{})
	close(released)

	gate, sink := delegating(t, blockingRule(make(chan struct{}), released, &runs, nil), func(
		ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any,
	) ([]map[string]any, error) {
		if asked.Add(1) == 1 {
			close(loading)
			<-ctx.Done()

			return nil, ctx.Err()
		}

		return rowsOf(map[string]any{"id": "f1", "ownerId": "ada"})(ctx, loader, keys)
	})
	cancelled, cancel := context.WithCancel(t.Context())
	first := make(chan error, 1)

	go func() {
		_, err := inFolder(cancelled, gate)
		first <- err
	}()

	<-loading

	ctx := watched(t.Context())
	second := make(chan error, 1)

	go func() {
		second <- visibleInFolder(ctx, gate)
	}()

	<-ctx.waiting
	cancel()

	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Errorf("the cancelled call: %v", err)
	}

	if err := <-second; err != nil || runs.Load() != 1 {
		t.Errorf("the waiting call: %v, %d runs", err, runs.Load())
	}

	sink.take(t, auditedEntry())
}

// TestAFailedStandingIsDecidedAgain fails the call deciding a standing, with its code rule's error, while another
// call waits on it: a failure memoizes nothing, so the waiting call decides the standing itself, as a call made after
// the failure would, and runs and audits the code rule too.
func TestAFailedStandingIsDecidedAgain(t *testing.T) {
	t.Parallel()

	started, release := make(chan struct{}), make(chan struct{})

	var runs atomic.Int64

	gate, sink := delegating(t, blockingRule(started, release, &runs, errApp), rowsOf(map[string]any{
		"id": "f1", "ownerId": "ada",
	}))
	first := make(chan error, 1)

	go func() {
		_, err := inFolder(t.Context(), gate)
		first <- err
	}()

	<-started

	ctx := watched(t.Context())
	second := make(chan error, 1)

	go func() {
		_, err := inFolder(ctx, gate)
		second <- err
	}()

	<-ctx.waiting
	close(release)

	if err1, err2 := <-first, <-second; !errors.Is(err1, errApp) || !errors.Is(err2, errApp) {
		t.Errorf("the calls: %v, %v", err1, err2)
	}

	if runs.Load() != 2 || sink.count(t, auditedEntry()) != 2 {
		t.Errorf("each call runs and audits the code rule: %d runs, %v", runs.Load(), sink.received)
	}
}
