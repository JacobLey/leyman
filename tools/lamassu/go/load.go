package lamassu

import (
	"context"
	"fmt"
	"runtime/debug"
	"slices"
)

// load is one call of a loader, for a viewer fact or a batch of row fact keys or row keys, which any number of the
// gate's calls may be waiting for. A load succeeds or fails as a whole, so err is the failure of every key it asked for.
//
// It lasts no longer than the calls that need it: when the last one leaves, its context is canceled, its slots leave
// the memo, and that call returns only once the loader has. So a loader never uses a connection its caller has taken
// back, and a call that needs the same keys later asks again.
type load struct {
	// done closes once the loader has returned. err and panicked, and the values of the load's slots, are written only
	// before it closes.
	done chan struct{}
	err  error
	// panicked is what the loader panicked with, nil when it didn't.
	panicked *loaderPanicError
	// waiting is how many calls need the load. The memo's lock guards it.
	waiting int
	// forget removes the load's slots from the memo, under its lock.
	forget func()
	cancel context.CancelFunc
}

func newLoad(forget func()) *load {
	return &load{done: make(chan struct{}), err: nil, panicked: nil, waiting: 0, forget: forget, cancel: nil}
}

func (l *load) finished() bool {
	select {
	case <-l.done:
		return true
	default:
		return false
	}
}

// start runs the load in a goroutine of its own, since a call that gives up leaves it to the others waiting. Its
// context has the values of the one given, and ends when the last call waiting leaves. A loader that panics, or ends
// its goroutine without returning (as a test's FailNow does), fails the load.
func (l *load) start(ctx context.Context, name string, run func(ctx context.Context) error) {
	ctx, l.cancel = context.WithCancel(context.WithoutCancel(ctx))

	go func() {
		returned := false

		defer func() {
			if recovered := recover(); recovered != nil {
				l.panicked = &loaderPanicError{value: recovered, stack: debug.Stack()}
				l.err = loaderError(name, "panicked: %v", recovered)
			} else if !returned {
				l.err = loaderError(name, "didn't return")
			}

			l.cancel()
			close(l.done)
		}()

		l.err = run(ctx)
		returned = true
	}()
}

// loaderPanicError is what a call panics with when a loader it started did: the loader's own panic with the loader's stack,
// which the call's doesn't show, as the loader ran in a goroutine of its own.
type loaderPanicError struct {
	value any
	stack []byte
}

func (p *loaderPanicError) Error() string {
	return fmt.Sprintf("%v\n\nthe loader's stack:\n%s", p.value, p.stack)
}

// Unwrap is the loader's panic when it was an error, for errors.Is and errors.As.
func (p *loaderPanicError) Unwrap() error {
	err, _ := p.value.(error)

	return err
}

// slot is a memoized viewer fact or row fact key (a checked value), or row key (a loaded row, nil when there is none),
// loaded by its load: nil for a value that needed no load. A slot is written only before its load's done closes, and
// the slots of one batch are allocated together.
type slot[T any] struct {
	load  *load
	value T
}

// settled is a slot that loaded: its value is in the memo.
func (s *slot[T]) settled() bool {
	return s.load == nil || (s.load.finished() && s.load.err == nil)
}

// join has a call wait for the loads of the slots it needs, each once, in order. It runs under the memo's lock, in the
// step that found the slots there, so no load ends between being found and being waited for.
func join[T any](slots []*slot[T]) []*load {
	var loads []*load

	for _, needed := range slots {
		// The slots of a batch are mostly in a row
		if needed.load == nil || (len(loads) > 0 && loads[len(loads)-1] == needed.load) ||
			slices.Contains(loads, needed.load) {
			continue
		}

		needed.load.waiting++
		loads = append(loads, needed.load)
	}

	return loads
}

// leave has a call wait for its loads no more, and ends those no other call waits for: it returns them, canceled and
// forgotten, but maybe still running.
func (m *memo) leave(loads []*load) []*load {
	m.mu.Lock()
	defer m.mu.Unlock()

	var abandoned []*load

	for _, left := range loads {
		left.waiting--

		if left.waiting == 0 && !left.finished() {
			left.forget()
			left.cancel()

			abandoned = append(abandoned, left)
		}
	}

	return abandoned
}

// await waits until every load a call joined has finished, so one that failed leaves the others' values in the memo, and
// fails with the first one's failure in order. A call whose context ends waits no more, and fails with that. started is
// the load the call started itself, or nil: its panic goes on in the call.
func (m *memo) await(ctx context.Context, loads []*load, started *load) error {
	err := firstFailure(ctx, loads)

	for _, abandoned := range m.leave(loads) {
		<-abandoned.done
	}

	if started != nil && started.finished() && started.panicked != nil {
		panic(started.panicked)
	}

	return err
}

func firstFailure(ctx context.Context, loads []*load) error {
	var failure error

	for _, needed := range loads {
		select {
		case <-needed.done:
		case <-ctx.Done():
		}

		if err := contextEnded(ctx); err != nil {
			return err
		}

		if failure == nil {
			failure = needed.err
		}
	}

	return failure
}

// contextEnded is the error of a call that needs a load and whose context has ended, or nil while it hasn't.
func contextEnded(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("lamassu: awaiting a load: %w", err)
	}

	return nil
}
