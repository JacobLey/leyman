package lamassu_test

import (
	"context"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// TestANilGateIsAnError calls everything that takes a gate with a nil one: each fails with a usage error, never a
// panic.
func TestANilGateIsAnError(t *testing.T) {
	t.Parallel()

	ctx := t.Context()

	var gate *lamassu.Gate

	views := lamassu.Views{Required: []string{"card"}, Optional: nil}
	keep := func(context.Context) (int, error) { return 0, nil }
	notes := lamassu.MustBind[Note, NoteKey](mustDefine(t, notesPolicy()), "note")
	cards := lamassu.MustProject[NoteCard](notes, "card")

	for name, call := range map[string]func() error{
		"Filter":     func() error { return errOf(gate.Filter(ctx, "note", nil, views)) },
		"Require":    func() error { return errOf(gate.Require(ctx, "note", nil, views)) },
		"Read":       func() error { return errOf(gate.Read(ctx, "note", map[string]any{"id": "n1"}, views)) },
		"Explain":    func() error { return errOf(gate.Explain(ctx, "note", nil, views)) },
		"FromCopies": func() error { return errOf(gate.FromCopies(ctx, "note", nil, views)) },
		"FromKeys":   func() error { return errOf(gate.FromKeys(ctx, "note", nil, views, lamassu.KeysFilter)) },
		"UnsafeBypass": func() error {
			return errOf(gate.UnsafeBypass(ctx, "note", nil, "a reason"))
		},
		"Scope":      func() error { return errOf(gate.Scope(ctx, "note", []string{"card"})) },
		"CountExact": func() error { return errOf(gate.CountExact(ctx, "note", []string{"card"}, nil)) },
		"Page": func() error {
			return errOf(gate.Page(ctx, "note", lamassu.PageOptions{
				Views: views, Fetch: nil, Cursor: lamassu.UnsafePlainCursors(), After: nil, Limit: 1, BatchSize: 0,
				MaxFetches: 1, Order: nil,
			}))
		},
		"CountVisible": func() error {
			return errOf(gate.CountVisible(ctx, "note", lamassu.CountOptions{
				Views: []string{"card"}, Fetch: nil, Cursor: lamassu.UnsafePlainCursors(), After: nil, BatchSize: 1,
				MaxFetches: 1,
			}))
		},
		"Authorize": func() error {
			return errOf(gate.Authorize(ctx, "note", lamassu.WriteRequest{
				Op: "delete", Row: nil, Key: map[string]any{"id": "n1"}, Patch: nil, Views: nil, Optional: nil,
				OnConflict: nil,
			}))
		},
		"AuthorizeMany": func() error {
			return errOf(gate.AuthorizeMany(ctx, "note", lamassu.WriteManyRequest{
				Op: "delete", Rows: nil, Keys: nil, Patch: nil, Views: nil, Optional: nil, Mode: lamassu.WriteAllOrNothing,
			}))
		},
		"Apply": func() error {
			return errOf(gate.Apply(ctx, &lamassu.Approval{Resource: "note", Op: "delete", Kind: "delete", Keys: nil}, nil))
		},
		"UnsafeRawWrite": func() error {
			return errOf(lamassu.UnsafeRawWrite(ctx, gate, "note", "a reason", keep))
		},
		"UnsafeUncheckedAggregate": func() error {
			return errOf(lamassu.UnsafeUncheckedAggregate(ctx, gate, "note", "a reason", keep))
		},
		"a typed call": func() error { return errOf(cards.Filter(ctx, gate, nil)) },
	} {
		expectKind(t, name, call(), lamassu.KindUsage)
	}
}

func mustDefine(t *testing.T, document map[string]any) *lamassu.Policy {
	t.Helper()

	policy, err := lamassu.DefinePolicy(document, nil)
	if err != nil {
		t.Fatal(err)
	}

	return policy
}

// TestPointerPrincipalsAreRefused creates gates for pointers to principals, nil or not: the gate tells the kinds of
// principal apart by their values, so a pointer is a usage error, never a panic or a principal of no kind.
func TestPointerPrincipalsAreRefused(t *testing.T) {
	t.Parallel()

	policy := mustDefine(t, notesPolicy())

	for name, principal := range map[string]lamassu.Principal{
		"a nil *User":             (*lamassu.User)(nil),
		"a *User":                 &lamassu.User{ID: "ada"},
		"a *UnboundedService":     &lamassu.UnboundedService{Name: "jobs", Reason: "nightly", Scope: []string{}},
		"a nil *Delegated":        (*lamassu.Delegated)(nil),
		"a nil *Service":          (*lamassu.Service)(nil),
		"a nil *UnboundedService": (*lamassu.UnboundedService)(nil),
	} {
		_, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: principal, Now: notesNow(), Sources: lamassu.Sources{Facts: nil, Resources: nil},
			Audit: noAudit,
		})
		expectKind(t, name, err, lamassu.KindUsage)
	}
}

// Retitles are patches whose title isn't a lamassu.Field.
type (
	PointerRetitle struct {
		Title *lamassu.Field[string]
	}
	EmbeddedField struct {
		lamassu.Field[string]
	}
	EmbeddedRetitle struct {
		Title EmbeddedField
	}
)

// Keys that hold their column other than as a field of their own.
type (
	EmbeddingKey struct {
		NoteKey
	}
	OptionKey struct {
		Key string `lamassu:"id,omitempty"`
	}
)

func TestBindingsRefuseWhatTheyCantRead(t *testing.T) {
	t.Parallel()

	notes := lamassu.MustBind[Note, NoteKey](mustDefine(t, notesPolicy()), "note")
	policy := mustDefine(t, notesPolicy())

	for name, err := range map[string]error{
		"a pointer to a Field":   errOf(lamassu.OpOf[PointerRetitle](notes, "retitle")),
		"a struct with a Field":  errOf(lamassu.OpOf[EmbeddedRetitle](notes, "retitle")),
		"an embedded key struct": errOf(lamassu.Bind[Note, EmbeddingKey](policy, "note")),
		"a tag with options":     errOf(lamassu.Bind[Note, OptionKey](policy, "note")),
	} {
		expectKind(t, name, err, lamassu.KindUsage)
	}
}

// TestNilPointersInTheBuilder builds policies holding nil pointers where the builder takes an interface: each writes
// null, which DefinePolicy rejects, never a panic.
func TestNilPointersInTheBuilder(t *testing.T) {
	t.Parallel()

	for name, change := range map[string]func(*lamassu.PolicyInput){
		"fact type": func(input *lamassu.PolicyInput) {
			input.Facts = []lamassu.FactInput{{Name: "tags", Type: (*lamassu.RecordType)(nil)}}
		},
		"group": func(input *lamassu.PolicyInput) {
			input.Resources["thing"].Writes.Groups["name"] = (*lamassu.RuleGroup)(nil)
		},
		"after": func(input *lamassu.PolicyInput) {
			input.Resources["thing"].Writes.Create.After = (*lamassu.KeepsVisible)(nil)
		},
	} {
		input, _ := zeroValueCases()
		change(&input)
		expectKind(t, name, errOf(lamassu.DefinePolicy(lamassu.BuildPolicy(input), nil)), lamassu.KindShape)
	}
}

func notesNow() time.Time {
	return time.UnixMilli(0)
}

// TestUnsafeCallsWithoutACallback calls the unsafe calls with a nil callback: a usage error, before the gate is spent
// or anything is audited (SPEC.md sections 7.3 and 14.3), so the gate still answers.
func TestUnsafeCallsWithoutACallback(t *testing.T) {
	t.Parallel()

	gate := notesGate(t, notesLoader(storedNotes()))

	_, err := lamassu.UnsafeRawWrite[int](t.Context(), gate, "note", "a reason", nil)
	expectKind(t, "UnsafeRawWrite", err, lamassu.KindUsage)

	_, err = lamassu.UnsafeUncheckedAggregate[int](t.Context(), gate, "note", "a reason", nil)
	expectKind(t, "UnsafeUncheckedAggregate", err, lamassu.KindUsage)

	if _, err := gate.Scope(t.Context(), "note", []string{"card"}); err != nil {
		t.Errorf("the gate was spent: %v", err)
	}
}
