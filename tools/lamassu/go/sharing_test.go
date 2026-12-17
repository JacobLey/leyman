package lamassu_test

import (
	"context"
	"errors"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// notesGate is a gate on the README's notes policy for ada, loading notes through load.
func notesGate(t *testing.T, load lamassu.BatchLoader) *lamassu.Gate {
	t.Helper()

	policy, err := lamassu.DefinePolicy(notesPolicy(), nil)
	if err != nil {
		t.Fatal(err)
	}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{
			Facts: nil, Resources: map[string]lamassu.ResourceSources{"note": {Load: load, Facts: nil}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

func storedNotes() map[string]map[string]any {
	return map[string]map[string]any{
		"n1": {"id": "n1", "owner": "ada", "title": "mine", "body": nil},
		"n2": {"id": "n2", "owner": "ada", "title": "also mine", "body": nil},
	}
}

func notesLoader(stored map[string]map[string]any) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			id, _ := key["id"].(string)
			answers[index] = lamassu.AnswerOf(stored[id])
		}

		return answers, nil
	}
}

// appliedKey applies an approval with an applier that returns each row as it was, and returns the key it was told to
// write.
func appliedKey(t *testing.T, gate *lamassu.Gate, approval *lamassu.Approval) any {
	t.Helper()

	var key any

	_, err := gate.Apply(t.Context(), approval, func(_ context.Context, write lamassu.ApplierInput) (
		[]map[string]any, error,
	) {
		key = write.Rows[0].Key["id"]

		return []map[string]any{write.Rows[0].Before}, nil
	})
	if err != nil {
		t.Fatal(err)
	}

	return key
}

// TestKeysHandedOutAreCopies changes the keys an approval and a loader are handed: the gate applies the key it
// decided on all the same.
func TestKeysHandedOutAreCopies(t *testing.T) {
	t.Parallel()

	stored := storedNotes()
	remove := lamassu.WriteRequest{
		Op: "delete", Row: nil, Key: map[string]any{"id": "n1"}, Patch: nil, Views: nil, Optional: nil, OnConflict: nil,
	}

	gate := notesGate(t, notesLoader(stored))

	decided, err := gate.Authorize(t.Context(), "note", remove)
	if err != nil || decided.Approval == nil {
		t.Fatalf("authorizing: %v, %v", decided, err)
	}

	decided.Approval.Keys[0]["id"] = "n2"

	if key := appliedKey(t, gate, decided.Approval); key != "n1" {
		t.Errorf("a changed approval key reached the applier: %v", key)
	}

	inner := notesLoader(stored)
	gate = notesGate(t, func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) (
		[]lamassu.Answer, error,
	) {
		answers, err := inner(ctx, loader, keys)
		for _, key := range keys {
			key["id"] = "n2"
		}

		return answers, err
	})

	decided, err = gate.Authorize(t.Context(), "note", remove)
	if err != nil || decided.Approval == nil {
		t.Fatalf("authorizing: %v, %v", decided, err)
	}

	if key := appliedKey(t, gate, decided.Approval); key != "n1" || decided.Approval.Keys[0]["id"] != "n1" {
		t.Errorf("a loader's change to its keys reached the approval: %v, %v", key, decided.Approval.Keys)
	}
}

// TestANilMapIsNoRow answers a key with a nil map, which is no row, as nil is.
func TestANilMapIsNoRow(t *testing.T) {
	t.Parallel()

	gate := notesGate(t, func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
		return []lamassu.Answer{lamassu.AnswerOf(map[string]any(nil))}, nil
	})

	read, err := gate.Read(t.Context(), "note", map[string]any{"id": "n1"}, lamassu.Views{
		Required: []string{"card"}, Optional: nil,
	})
	if err != nil || read.Found {
		t.Errorf("a nil map read as %v, %v", read, err)
	}
}

// TestACancelledCallerLeavesTheLoad cancels the call that started a load while another awaits it: the caller stops
// waiting, and the load finishes for the other call and the rest of the gate.
func TestACancelledCallerLeavesTheLoad(t *testing.T) {
	t.Parallel()

	started := make(chan struct{})
	release := make(chan struct{})
	loaded := make(chan error, 1)
	inner := notesLoader(storedNotes())

	gate := notesGate(t, func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) (
		[]lamassu.Answer, error,
	) {
		close(started)
		<-release

		loaded <- ctx.Err()

		return inner(ctx, loader, keys)
	})
	card, key := lamassu.Views{Required: []string{"card"}, Optional: nil}, map[string]any{"id": "n1"}
	first, cancel := context.WithCancel(t.Context())
	firstDone := make(chan error, 1)

	go func() {
		_, err := gate.Read(first, "note", key, card)
		firstDone <- err
	}()

	<-started

	secondDone := make(chan lamassu.ReadResult, 1)

	go func() {
		read, _ := gate.Read(t.Context(), "note", key, card)
		secondDone <- read
	}()

	cancel()

	// Only a gate that kept the caller waiting on the load takes this long
	select {
	case err := <-firstDone:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("the cancelled caller: %v", err)
		}
	case <-time.After(10 * time.Second):
		close(release)
		t.Fatal("the cancelled caller still waits on the load")
	}

	close(release)

	if err := <-loaded; err != nil {
		t.Errorf("the loader's context was cancelled with its caller: %v", err)
	}

	if read := <-secondDone; !read.Found {
		t.Error("the call awaiting the load didn't get its row")
	}

	if read, err := gate.Read(t.Context(), "note", key, card); err != nil || !read.Found {
		t.Errorf("a later call: %v, %v", read, err)
	}
}

// TestACancelledCallerStopsWaitingOnFacts cancels a call while a viewer fact, then a row fact, loads.
func TestACancelledCallerStopsWaitingOnFacts(t *testing.T) {
	t.Parallel()

	for _, view := range []string{"main", "owned"} {
		started, release := make(chan struct{}), make(chan struct{})
		block := func() {
			close(started)
			<-release
		}
		sources := labSources()
		sources.Facts["teams"] = func(context.Context, lamassu.LoaderContext) (any, error) {
			block()

			return []any{"a"}, nil
		}
		sources.Resources["item"].Facts["labels"] = func(context.Context, lamassu.LoaderContext, []map[string]any) (
			[]lamassu.Answer, error,
		) {
			block()

			return []lamassu.Answer{lamassu.AnswerOf([]any{"a"})}, nil
		}
		gate := labGate(t.Context(), t, sources, noAudit)
		ctx, cancel := context.WithCancel(t.Context())

		go func() {
			<-started
			cancel()
		}()

		_, err := gate.Filter(ctx, "item", []map[string]any{item("i1", 1)}, lamassu.Views{
			Required: []string{view}, Optional: nil,
		})
		if !errors.Is(err, context.Canceled) {
			t.Errorf("%s: %v", view, err)
		}

		close(release)
	}
}
