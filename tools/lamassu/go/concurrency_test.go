package lamassu_test

import (
	"context"
	"encoding/json"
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

// pausing waits a moment before each load, so calls sharing a gate interleave their loads.
func pausing(load lamassu.BatchLoader) lamassu.BatchLoader {
	return func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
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
				"folder": {Load: pausing(answerEach(folderOf)), Facts: nil},
				"doc": {
					Load: pausing(answerEach(func(key map[string]any) any { return byID[key["id"]] })),
					Facts: map[string]lamassu.BatchLoader{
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

// take checks an entry arrived exactly once, and forgets it.
func (s *countingSink) take(t *testing.T, entry map[string]any) {
	t.Helper()

	data, err := json.Marshal(entry)
	if err != nil {
		t.Fatal(err)
	}

	if count := s.received[string(data)]; count != 1 {
		t.Errorf("%s arrived %d times", data, count)
	}

	delete(s.received, string(data))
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
