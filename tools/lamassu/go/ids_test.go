package lamassu_test

import (
	"context"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// TestStringsThatArentUTF8 hands the gate strings that aren't valid UTF-8, which another implementation could read as
// other strings (SPEC.md section 2, "Strings"): a row's is a row error, a loaded one a loader error, a subject a usage
// error, and a policy's a shape error.
func TestStringsThatArentUTF8(t *testing.T) {
	t.Parallel()

	policy := invalidBytesPolicy(t)
	load := func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			answers[index] = lamassu.AnswerOf(map[string]any{"id": key["id"], "owner": "ada\xff"})
		}

		return answers, nil
	}
	gateFor := func(subject any) (*lamassu.Gate, error) {
		return lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: subject}, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{
				Facts: nil, Resources: map[string]lamassu.ResourceSources{"folder": {Load: load, Facts: nil}},
			},
		})
	}

	_, err := gateFor("ada\xff")
	expectKind(t, "a subject", err, lamassu.KindUsage)

	gate, err := gateFor("ada")
	if err != nil {
		t.Fatal(err)
	}

	folder := lamassu.Views{Required: []string{"viaFolder"}, Optional: nil}
	for kind, doc := range map[lamassu.Kind]map[string]any{
		lamassu.KindRow:    {"id": "d\xfe", "folder": "f1"},
		lamassu.KindLoader: {"id": "d1", "folder": "f1"},
	} {
		_, err := gate.Filter(t.Context(), "doc", []map[string]any{doc}, folder)
		expectKind(t, string(kind), err, kind)
	}

	literal := lamassu.BuildPolicy(lamassu.PolicyInput{ //nolint:exhaustruct_v5 // Only what the literal needs
		Subject: lamassu.TypeString,
		Resources: map[string]lamassu.ResourceInput{"doc": { //nolint:exhaustruct_v5 // Only what the literal needs
			Key: []string{"id"}, Columns: map[string]lamassu.ValueType{"id": "string"},
			Views: map[string]lamassu.ViewInput{"card": { //nolint:exhaustruct_v5 // Only what the literal needs
				Columns: []string{"id"},
				Allow: []lamassu.Rule{{
					Name: "named", Condition: lamassu.Eq(lamassu.Col("id"), lamassu.Literal("d\xff")), Reason: "",
				}},
			}},
		}},
	})
	_, err = lamassu.DefinePolicy(literal, nil)
	expectKind(t, "a literal", err, lamassu.KindShape)
}

// invalidBytesPolicy has documents seen through their folder, or when shared.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func invalidBytesPolicy(t *testing.T) *lamassu.Policy {
	t.Helper()

	owner := lamassu.Rule{Name: "owner", Condition: lamassu.Eq(lamassu.Col("owner"), lamassu.Subject())}

	policy, err := lamassu.DefinePolicy(lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: lamassu.TypeString,
		Resources: map[string]lamassu.ResourceInput{
			"folder": {
				Key: []string{"id"}, Columns: map[string]lamassu.ValueType{"id": "string", "owner": "string"},
				Views: map[string]lamassu.ViewInput{"card": {Columns: []string{"id"}, Allow: []lamassu.Rule{owner}}},
			},
			"doc": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": "string", "folder": "string"},
				Facts:   []lamassu.RowFactInput{{Name: "shared", Key: []string{"id"}, Type: lamassu.TypeBoolean}},
				Views: map[string]lamassu.ViewInput{
					"viaFolder": {Columns: []string{"id"}, Allow: []lamassu.Rule{
						{Name: "folder", Condition: lamassu.Visible("folder.card", "folder")},
					}},
					"viaShare": {Columns: []string{"id"}, Allow: []lamassu.Rule{
						{Name: "shared", Condition: lamassu.Is(lamassu.Fact("shared"))},
					}},
				},
			},
		},
	}), nil)
	if err != nil {
		t.Fatal(err)
	}

	return policy
}
