package lamassutest_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
	"github.com/JacobLey/leyman/tools/lamassu/go/lamassutest"
)

func memoryWorld() lamassutest.MemoryWorld {
	return lamassutest.MemoryWorld{
		Facts: map[string]any{"kinds": []string{"a"}},
		Resources: map[string]lamassutest.MemoryResource{
			"item": {
				Rows: []map[string]any{
					{"id": 1, "kind": "a", "ownerId": nil}, {"id": int64(2), "kind": "b", "ownerId": int64(1)},
				},
				Facts: map[string][]lamassutest.MemoryFact{
					"pinned": {{Key: map[string]any{"id": 4}, Value: true}, {Key: map[string]any{"id": 1}, Value: false}},
				},
			},
		},
	}
}

func TestMemorySourcesAnswerFromTheWorld(t *testing.T) {
	t.Parallel()

	memory := lamassutest.NewMemorySources(memoryWorld())
	loader := lamassu.LoaderContext{Subject: int64(1), Now: 0}

	kinds, kindsErr := memory.Sources.Facts["kinds"](t.Context(), loader)
	keys := []map[string]any{{"id": int64(4)}, {"id": int64(1)}, {"id": int64(9)}}
	pinned, pinnedErr := memory.Sources.Resources["item"].Facts["pinned"](t.Context(), loader, keys)

	// The log keeps the keys as asked, whatever happens to them later
	keys[0]["id"] = int64(5)

	rows, rowsErr := memory.Sources.Resources["item"].Load(t.Context(), loader, []map[string]any{
		{"id": int64(2)}, {"id": int64(9)}, {"id": int64(1)},
	})

	// A row nobody finds is nil itself, not a nil map, which the gate would read as a row
	answered := fmt.Sprint(kinds, pinned, rows[0], rows[1] == lamassu.AnswerOf(nil), rows[2], errors.Join(kindsErr, pinnedErr, rowsErr))
	if expected := "[a] [{true true} {false true} {<nil> false}] {map[id:2 kind:b ownerId:1] true} true " +
		"{map[id:1 kind:a ownerId:<nil>] true} <nil>"; answered != expected {
		t.Fatalf("expected %s, got %s", expected, answered)
	}

	logged, err := json.Marshal(memory.Log())
	if err != nil {
		t.Fatal(err)
	}

	expected := `[{"fact":"kinds"},{"resource":"item","fact":"pinned","keys":[{"id":4},{"id":1},{"id":9}]},` +
		`{"resource":"item","keys":[{"id":2},{"id":9},{"id":1}]}]`
	if string(logged) != expected {
		t.Fatalf("expected the log %s, got %s", expected, logged)
	}
}

func TestMemorySourcesLeaveOutWhatTheWorldDoes(t *testing.T) {
	t.Parallel()

	policy := testPolicy(t)
	memory := lamassutest.NewMemorySources(lamassutest.MemoryWorld{
		Facts: nil,
		Resources: map[string]lamassutest.MemoryResource{
			"item": {Rows: nil, Facts: map[string][]lamassutest.MemoryFact{"pinned": {}}},
			"part": {Rows: []map[string]any{}, Facts: nil},
		},
	})

	// Rows, even none, give a Load; a resource without rows has none
	if len(memory.Sources.Facts) != 0 || memory.Sources.Resources["item"].Load != nil ||
		memory.Sources.Resources["part"].Load == nil {
		t.Fatalf("unexpected sources %+v", memory.Sources)
	}

	options := gateOptions()
	options.Principal, options.Sources = lamassu.User{ID: int64(1)}, memory.Sources

	gate, err := lamassu.NewGate(t.Context(), policy, options)
	if err != nil {
		t.Fatal(err)
	}

	// A key the world leaves out is unanswered, which fails the gate closed
	_, err = gate.Filter(t.Context(), "item", []map[string]any{{"id": int64(1), "kind": "b", "ownerId": nil}},
		lamassu.Views{Required: []string{"facts"}, Optional: nil})
	expectError(t, err, lamassu.ErrLoader)

	read, err := gate.Read(t.Context(), "part", map[string]any{"ws": int64(1), "id": int64(1)},
		lamassu.Views{Required: []string{"read"}, Optional: nil})
	if err != nil || read.Found {
		t.Fatalf("unexpected %+v, %v", read, err)
	}

	// A name the policy doesn't declare is the gate's to refuse
	options.Sources = lamassutest.NewMemorySources(lamassutest.MemoryWorld{
		Facts: map[string]any{"admin": true}, Resources: nil,
	}).Sources
	_, err = lamassu.NewGate(t.Context(), policy, options)
	expectError(t, err, lamassu.ErrUsage)
}

func TestMemorySourcesFailAnAmbiguousWorld(t *testing.T) {
	t.Parallel()

	memory := lamassutest.NewMemorySources(lamassutest.MemoryWorld{
		Facts: nil,
		Resources: map[string]lamassutest.MemoryResource{"item": {
			Rows: []map[string]any{{"id": 1}, {"id": 1.0}, {"id": func() {}}},
			Facts: map[string][]lamassutest.MemoryFact{
				"pinned": {{Key: map[string]any{"id": 1}, Value: true}, {Key: map[string]any{"id": int64(1)}, Value: false}},
			},
		}},
	})
	loader := lamassu.LoaderContext{Subject: nil, Now: 0}
	keys := []map[string]any{{"id": int64(1)}}

	_, err := memory.Sources.Resources["item"].Load(t.Context(), loader, keys)
	if !errors.Is(err, lamassutest.ErrAmbiguousWorld) || err.Error() !=
		`lamassutest: the world is ambiguous: item has two rows for key {"id":1}` {
		t.Fatalf("unexpected %v", err)
	}

	_, err = memory.Sources.Resources["item"].Facts["pinned"](t.Context(), loader, keys)
	if !errors.Is(err, lamassutest.ErrAmbiguousWorld) || err.Error() !=
		`lamassutest: the world is ambiguous: item.pinned has two values for key {"id":1}` {
		t.Fatalf("unexpected %v", err)
	}

	// A row whose key can't be written as JSON matches no key
	rows, err := memory.Sources.Resources["item"].Load(t.Context(), loader, []map[string]any{{"id": int64(2)}})
	if err != nil || rows[0] != lamassu.AnswerOf(nil) {
		t.Fatalf("unexpected %v, %v", rows, err)
	}
}

func TestMemorySourcesLogConcurrentCalls(t *testing.T) {
	t.Parallel()

	memory := lamassutest.NewMemorySources(memoryWorld())
	loader := lamassu.LoaderContext{Subject: nil, Now: 0}

	var group sync.WaitGroup

	for index := range 20 {
		group.Go(func() {
			_, _ = memory.Sources.Resources["item"].Load(t.Context(), loader, []map[string]any{{"id": int64(index)}})
			_ = memory.Log()
		})
	}

	group.Wait()

	if len(memory.Log()) != 20 {
		t.Fatalf("expected 20 entries, got %d", len(memory.Log()))
	}
}
