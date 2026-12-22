package lamassu

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

// The defensive paths no call reaches: a call loads a tier for every row whose relevant rules wait on it before
// stepping them, so a rule never reads a tier that has come but not loaded for its row.

func TestFactNotLoaded(t *testing.T) {
	t.Parallel()

	pending := &slot[checked]{load: newLoad(nil), value: checked{value: nil, raw: nil}}
	if pending.settled() || slotFact(pending).state != factPending || slotFact(nil).state != factPending {
		t.Error("a slot in flight isn't in the memo")
	}

	// A value that needed no load, such as a relational fact's for a null key
	needless := &slot[checked]{load: nil, value: checked{value: false, raw: false}}
	if got := slotFact(needless); got.state != factLoaded || got.value != false {
		t.Error("a slot without a load is in the memo")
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

// TestStringsAsWritten parses JSON strings: a lone surrogate escape or an invalid byte is kept as written, as bytes
// that aren't valid UTF-8, and everything else reads as encoding/json reads it.
func TestStringsAsWritten(t *testing.T) {
	t.Parallel()

	// "%" stands for a backslash and "u", to keep the escapes readable here
	for text, want := range map[string]string{
		`"plain ß %00e9 %d83d%de00"`: "plain ß é 😀",
		`"\\ud800 is no escape"`:     `\ud800 is no escape`,
		`"a%d800"`:                   "a\xed\xa0\x80",
		`"%dc00b"`:                   "\xed\xb0\x80b",
		`"%d800%0041"`:               "\xed\xa0\x80A",
		`"%d800%d800"`:               "\xed\xa0\x80\xed\xa0\x80",
		`"\"\\\/\b\f\n\r\t%0041%00e9%20ac%d83d%de00%d800"`: "\"\\/\b\f\n\r\tAé€😀\xed\xa0\x80",
		"\"raw \xff byte\"": "raw \xff byte",
	} {
		text = strings.ReplaceAll(text, "%", `\`+"u")
		want = strings.ReplaceAll(want, "%", `\`+"u")

		got, err := parseJSON([]byte(text))
		if err != nil || got != want {
			t.Errorf("%s read as %q (%v), not %q", text, got, err, want)
		}
	}

	document, err := parseJSON([]byte(strings.ReplaceAll(`{"a%d800": ["%dfff"]}`, "%", `\`+"u")))
	if err != nil || !reflect.DeepEqual(document, map[string]any{"a\xed\xa0\x80": []any{"\xed\xbf\xbf"}}) {
		t.Errorf("read keys and elements as %q (%v)", document, err)
	}
}
