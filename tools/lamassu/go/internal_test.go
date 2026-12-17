package lamassu

import (
	"slices"
	"testing"
)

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

func TestIDsAreInjective(t *testing.T) {
	t.Parallel()

	// Each pair differs, in bytes that aren't valid UTF-8, in type, or in where one value ends
	pairs := [][2][]any{
		{{"a\xfe"}, {"a\xff"}},
		{{"a\xfe"}, {"a�"}},
		{{"1"}, {int64(1)}},
		{{"true"}, {true}},
		{{nil}, {"null"}},
		{{"a", "b"}, {"ab"}},
		{{"a;", "b"}, {"a", ";b"}},
		{{int64(1), int64(23)}, {int64(12), int64(3)}},
		{{"s1:a"}, {"a", "a"}},
	}

	for _, pair := range pairs {
		if idOf(pair[0]) == idOf(pair[1]) {
			t.Errorf("%q and %q share the id %q", pair[0], pair[1], idOf(pair[0]))
		}
	}

	same := []any{"a\xfe", int64(1), false, nil}
	if idOf(same) != idOf(slices.Clone(same)) {
		t.Error("equal values have different ids")
	}
}
