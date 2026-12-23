package lamassu_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// How long a load lasts: it is shared by the calls that need it, and ends with the last of them.

// loadKind is one of the three things a gate loads, with a call that needs it: sources has load run in its loader, and
// answers as labSources does once load returns nil.
type loadKind struct {
	name    string
	sources func(load func(ctx context.Context) error) lamassu.Sources
	call    func(ctx context.Context, gate *lamassu.Gate) error
}

// after is a loader that runs load before another.
func after[A any](load func(ctx context.Context) error, loader batchLoader[A]) batchLoader[A] {
	return func(ctx context.Context, given lamassu.LoaderContext, keys []map[string]any) ([]A, error) {
		if err := load(ctx); err != nil {
			return nil, err
		}

		return loader(ctx, given, keys)
	}
}

func loadKinds() []loadKind {
	filter := func(view string) func(ctx context.Context, gate *lamassu.Gate) error {
		return func(ctx context.Context, gate *lamassu.Gate) error {
			_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", 1)}, lamassu.Views{
				Required: []string{view}, Optional: nil,
			})

			return err //nolint:wrapcheck // The tests check the gate's own errors
		}
	}

	return []loadKind{
		{
			name: "viewer fact", call: filter("main"),
			sources: func(load func(ctx context.Context) error) lamassu.Sources {
				sources := labSources()
				sources.Facts["teams"] = func(ctx context.Context, _ lamassu.LoaderContext) (any, error) {
					return []any{"a"}, load(ctx)
				}

				return sources
			},
		},
		{
			name: "row fact", call: filter("owned"),
			sources: func(load func(ctx context.Context) error) lamassu.Sources {
				sources := labSources()
				facts := sources.Resources["item"].Facts
				facts["labels"] = after(load, facts["labels"])

				return sources
			},
		},
		{
			name: "rows",
			call: func(ctx context.Context, gate *lamassu.Gate) error {
				_, err := gate.Read(ctx, "item", map[string]any{"id": "i1"}, lamassu.Views{
					Required: []string{"main"}, Optional: nil,
				})

				return err //nolint:wrapcheck // The tests check the gate's own errors
			},
			sources: func(load func(ctx context.Context) error) lamassu.Sources {
				sources := labSources()
				sources.Resources["item"] = lamassu.ResourceSources{
					Load: after(load, sources.Resources["item"].Load), Facts: sources.Resources["item"].Facts,
				}

				return sources
			},
		},
	}
}

// TestALoadEndsWithItsLastCall cancels the only call that needs a load: the loader's context ends, the call returns
// once the loader has, and a later call asks again rather than finding the cancellation.
func TestALoadEndsWithItsLastCall(t *testing.T) {
	t.Parallel()

	for _, kind := range loadKinds() {
		ctx, cancel := context.WithCancel(t.Context())

		var asked atomic.Int64

		// Not atomic: the race detector fails the test if the call returns before the loader does
		returned := false
		gate := labGate(t.Context(), t, kind.sources(func(ctx context.Context) error {
			if asked.Add(1) > 1 {
				return nil
			}

			cancel()
			<-ctx.Done()

			returned = true

			return ctx.Err()
		}), noAudit)

		if err := kind.call(ctx, gate); !errors.Is(err, context.Canceled) || !returned {
			t.Errorf("%s: %v, and the loader returned: %t", kind.name, err, returned)
		}

		if err := kind.call(t.Context(), gate); err != nil || asked.Load() != 2 {
			t.Errorf("%s: a later call: %v, asked %d times", kind.name, err, asked.Load())
		}
	}
}

// TestALoadOutlivesTheCallThatStartedIt cancels the call that started a load while another waits for it: the caller
// returns at once, and the load goes on for the other call and the rest of the gate.
func TestALoadOutlivesTheCallThatStartedIt(t *testing.T) {
	t.Parallel()

	for _, kind := range loadKinds() {
		started, release := make(chan struct{}), make(chan struct{})

		var asked atomic.Int64

		gate := labGate(t.Context(), t, kind.sources(func(ctx context.Context) error {
			asked.Add(1)
			close(started)
			<-release

			return ctx.Err()
		}), noAudit)
		first, cancel := context.WithCancel(t.Context())
		firstDone, secondDone := make(chan error, 1), make(chan error, 1)

		go func() { firstDone <- kind.call(first, gate) }()

		<-started

		second := watched(t.Context())

		go func() { secondDone <- kind.call(second, gate) }()

		<-second.waiting
		cancel()

		if err := <-firstDone; !errors.Is(err, context.Canceled) {
			t.Errorf("%s: the canceled caller: %v", kind.name, err)
		}

		close(release)

		if err := <-secondDone; err != nil {
			t.Errorf("%s: the call waiting for the load: %v", kind.name, err)
		}

		if err := kind.call(t.Context(), gate); err != nil || asked.Load() != 1 {
			t.Errorf("%s: a later call: %v, asked %d times", kind.name, err, asked.Load())
		}
	}
}

// TestAFailedKeyLeavesTheOthersLoading asks for a key whose load failed beside one not asked before: the call fails, and
// the other key's load finishes and is kept, so a later call doesn't ask for it again.
func TestAFailedKeyLeavesTheOthersLoading(t *testing.T) {
	t.Parallel()

	sources := labSources()
	facts := sources.Resources["item"].Facts
	labels := facts["labels"]
	asked := []string{}

	facts["labels"] = func(ctx context.Context, given lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		for _, key := range keys {
			asked = append(asked, fmt.Sprint(key["id"]))
		}

		if keys[0]["id"] == "i1" {
			return nil, errApp
		}

		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(20 * time.Millisecond):
			return labels(ctx, given, keys)
		}
	}

	gate := labGate(t.Context(), t, sources, noAudit)
	filter := func(ids ...string) error {
		rows := make([]map[string]any, 0, len(ids))
		for _, id := range ids {
			rows = append(rows, item(id, 1))
		}

		_, err := gate.Filter(t.Context(), "item", rows, lamassu.Views{Required: []string{"owned"}, Optional: nil})

		return err //nolint:wrapcheck // The test checks the gate's own errors
	}

	if err := filter("i1"); !errors.Is(err, errApp) {
		t.Errorf("the first call: %v", err)
	}

	if err := filter("i1", "i2"); !errors.Is(err, errApp) {
		t.Errorf("a call with the failed key: %v", err)
	}

	if err := filter("i2"); err != nil {
		t.Errorf("a call with the other key: %v", err)
	}

	if !slices.Equal(asked, []string{"i1", "i2"}) {
		t.Errorf("the loader was asked for %v", asked)
	}
}

// TestACallWhoseContextEndedLoadsNothing makes calls whose context has already ended: each fails, whatever is
// memoized, and starts no loader.
func TestACallWhoseContextEndedLoadsNothing(t *testing.T) {
	t.Parallel()

	ended, cancel := context.WithCancel(t.Context())
	cancel()

	for _, kind := range loadKinds() {
		asked := 0
		gate := labGate(t.Context(), t, kind.sources(func(context.Context) error {
			asked++

			return nil
		}), noAudit)

		if err := kind.call(ended, gate); !errors.Is(err, context.Canceled) || asked != 0 {
			t.Errorf("%s: %v, asked %d times", kind.name, err, asked)
		}

		if err := kind.call(t.Context(), gate); err != nil || asked != 1 {
			t.Errorf("%s: a call whose context goes on: %v, asked %d times", kind.name, err, asked)
		}

		if err := kind.call(ended, gate); !errors.Is(err, context.Canceled) {
			t.Errorf("%s: with everything memoized: %v", kind.name, err)
		}
	}
}

// TestALoaderThatEndsItsGoroutineFailsTheCall has loaders end their goroutine, as FailNow of a test's own assertions
// does: the call fails closed rather than waiting for an answer that never comes.
func TestALoaderThatEndsItsGoroutineFailsTheCall(t *testing.T) {
	t.Parallel()

	for _, kind := range loadKinds() {
		gate := labGate(t.Context(), t, kind.sources(func(context.Context) error {
			runtime.Goexit()

			return nil
		}), noAudit)
		done := make(chan error, 1)

		go func() { done <- kind.call(t.Context(), gate) }()

		select {
		case err := <-done:
			expectKind(t, kind.name, err, lamassu.KindLoader)

			if !strings.HasSuffix(err.Error(), "didn't return") {
				t.Errorf("%s: %v", kind.name, err)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: the call hangs", kind.name)
		}
	}
}

func panicInLoader(context.Context) error {
	panic(errApp)
}

// TestALoadersPanicNamesTheLoader panics in each loader: the panic that reaches the call says what the loader panicked
// with, and where.
func TestALoadersPanicNamesTheLoader(t *testing.T) {
	t.Parallel()

	for _, kind := range loadKinds() {
		gate := labGate(t.Context(), t, kind.sources(panicInLoader), noAudit)

		func() {
			defer func() {
				recovered, _ := recover().(error)
				if !errors.Is(recovered, errApp) || !strings.Contains(recovered.Error(), "panicInLoader") {
					t.Errorf("%s: panicked with %v", kind.name, recovered)
				}
			}()

			_ = kind.call(t.Context(), gate) // It panics
		}()
	}
}

// TestATransactionIsFreeOnceItsCallReturns cancels a call whose loader is running a query on the caller's own
// transaction: by the time the call returns, the loader is done with the connection, so rolling back isn't a race.
func TestATransactionIsFreeOnceItsCallReturns(t *testing.T) {
	t.Parallel()

	conn, err := pgx.Connect(t.Context(), os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}

	defer func() { _ = conn.Close(context.WithoutCancel(t.Context())) }()

	transaction, err := conn.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}

	kind := loadKinds()[0]
	ctx, cancel := context.WithCancel(t.Context())
	gate := labGate(t.Context(), t, kind.sources(func(ctx context.Context) error {
		cancel()

		_, err := transaction.Exec(ctx, "SELECT pg_sleep(30)")

		return err //nolint:wrapcheck // A loader's own error
	}), noAudit)

	if err := kind.call(ctx, gate); !errors.Is(err, context.Canceled) {
		t.Errorf("the canceled call: %v", err)
	}

	// The rollback finds a connection no query is using: pgx closed it, as it does when a query's context ends
	if err := transaction.Rollback(t.Context()); err != nil && strings.Contains(err.Error(), "busy") {
		t.Errorf("rolling back: %v", err)
	}
}
