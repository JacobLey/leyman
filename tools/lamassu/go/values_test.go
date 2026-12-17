package lamassu_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// OwnerID is a named string type, as an app's ids often are.
type OwnerID string

// taggedGate is a gate for the subject over notes with tags, which their owner sees.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func taggedGate(t *testing.T, subject any) *lamassu.Gate {
	t.Helper()

	owner := lamassu.Rule{Name: "owner", Condition: lamassu.Eq(lamassu.Col("owner"), lamassu.Subject())}
	policy := mustDefine(t, lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: lamassu.TypeString,
		Resources: map[string]lamassu.ResourceInput{"note": {
			Key:     []string{"id"},
			Columns: map[string]lamassu.ValueType{"id": "string", "owner": "string", "tags": "set<string>"},
			Views: map[string]lamassu.ViewInput{
				"card": {Columns: []string{"id", "tags"}, Allow: []lamassu.Rule{owner}},
			},
		}},
	}))

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: subject}, Now: notesNow(), Sources: lamassu.Sources{Facts: nil, Resources: nil},
		Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

// TestValuesKeepTheirTypes hands in sets of several Go types and named strings: the gate reads each as its value, and
// hands back a copy of what it was given, of the same type.
func TestValuesKeepTheirTypes(t *testing.T) {
	t.Parallel()

	card := lamassu.Views{Required: []string{"card"}, Optional: nil}

	for _, subject := range []any{"ada", OwnerID("ada")} {
		for _, tags := range []any{[]string{"a"}, [1]string{"a"}, []OwnerID{"a"}, []any{"a"}} {
			given := map[string]any{"id": "n1", "owner": OwnerID("ada"), "tags": tags}

			result, err := taggedGate(t, subject).Filter(t.Context(), "note", []map[string]any{given}, card)
			if err != nil || len(result.Visible) != 1 {
				t.Fatalf("%T, %T: %v, %v", subject, tags, result, err)
			}

			if got := result.Visible[0]["tags"]; !reflect.DeepEqual(got, tags) {
				t.Errorf("%T came back as %T", tags, got)
			}
		}
	}

	given := []string{"a"}
	result, _ := taggedGate(t, "ada").Filter(t.Context(), "note", []map[string]any{
		{"id": "n1", "owner": "ada", "tags": given},
	}, card)
	result.Visible[0]["tags"].([]string)[0] = "changed" //nolint:forcetypeassert // A []string, as checked above

	if given[0] != "a" {
		t.Error("the set handed back is the caller's own slice")
	}
}

// TestTimesReadAsTheirFloor hands the gate times finer than milliseconds, on both sides of the epoch: each reads as
// the floor of its epoch milliseconds (SPEC.md section 4, "Database times"), so 0.1 ms before the epoch is -1, not 0.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func TestTimesReadAsTheirFloor(t *testing.T) {
	t.Parallel()

	for nanoseconds, millisecond := range map[int64]int64{
		1_900_000: 1, -100_000: -1, -1_000_000: -1, -1_000_001: -2, 1_800_000_000_000_999_999: 1_800_000_000_000,
	} {
		policy := mustDefine(t, lamassu.BuildPolicy(lamassu.PolicyInput{
			Subject: lamassu.TypeString,
			Resources: map[string]lamassu.ResourceInput{"event": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": "string", "at": "timestamp"},
				Views: map[string]lamassu.ViewInput{"card": {Columns: []string{"id"}, Allow: []lamassu.Rule{{
					Name: "then", Condition: lamassu.Eq(lamassu.Col("at"), lamassu.Literal(millisecond)),
				}}}},
			}},
		}))

		gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: "ada"}, Now: notesNow(), Sources: lamassu.Sources{Facts: nil, Resources: nil},
			Audit: noAudit,
		})
		if err != nil {
			t.Fatal(err)
		}

		row := map[string]any{"id": "e1", "at": time.Unix(0, nanoseconds)}

		result, err := gate.Filter(t.Context(), "event", []map[string]any{row}, lamassu.Views{
			Required: []string{"card"}, Optional: nil,
		})
		if err != nil || len(result.Visible) != 1 {
			t.Errorf("%d ns isn't read as %d ms: %v, %v", nanoseconds, millisecond, result, err)
		}
	}
}

// TestNoOrderBySet pages in the order of a set column a view shows: a set has no order (SPEC.md section 7.7).
func TestNoOrderBySet(t *testing.T) {
	t.Parallel()

	_, err := taggedGate(t, "ada").Page(t.Context(), "note", lamassu.PageOptions{
		Views: lamassu.Views{Required: []string{"card"}, Optional: nil},
		Fetch: func(context.Context, lamassu.CandidateRequest) (lamassu.Candidates, error) {
			return lamassu.RowCandidates(nil), nil
		},
		Cursor: lamassu.UnsafePlainCursors(), Limit: 1, After: nil, BatchSize: 0, MaxFetches: 1,
		Order: []lamassu.PageOrder{{Column: "tags", Direction: lamassu.Asc, Nulls: ""}},
	})
	expectKind(t, "an order by a set", err, lamassu.KindUsage)
}
