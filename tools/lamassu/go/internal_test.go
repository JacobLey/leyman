package lamassu

import "testing"

// The defensive paths no call reaches: a call loads a tier for every row whose relevant rules wait on it before
// stepping them, so a rule never reads a tier that has come but not loaded for its row.

func TestFactNotLoaded(t *testing.T) {
	t.Parallel()

	pending := &slot{done: make(chan struct{}), err: nil, value: checked{value: nil, raw: nil}, row: nil}
	if pending.settled() || slotFact(pending).state != factPending || slotFact(nil).state != factPending {
		t.Error("a slot in flight isn't in the memo")
	}

	if standingFact(boolean(true), false).state != factPending {
		t.Error("a standing not recorded isn't in the memo")
	}
}

func TestReadAfter(t *testing.T) {
	t.Parallel()

	// Only the rules of an update read `after`, which a write gives its rows
	rowEnv := &env{
		row: nil, rawRow: nil, after: map[string]any{"level": int64(2)}, context: RuleContext{Now: 0, Subject: nil},
		fact: nil, onCode: nil,
	}

	read := rowEnv.read(argument{from: fromAfter, column: "level", tier: 0, field: "", hasField: false, value: nil})
	if read.value != int64(2) {
		t.Errorf("got %v", read.value)
	}
}
