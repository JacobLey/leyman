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

func TestInvalidValueMessage(t *testing.T) {
	t.Parallel()

	// A write returns an invalid value as its outcome, never as an error, but it carries its message all the same
	if got := invalidAt(nil)("title", "is missing").Error(); got != "lamassu: title is missing" {
		t.Errorf("got %q", got)
	}
}
