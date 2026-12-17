package lamassu_test

import (
	"context"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// TestKeysDifferingInInvalidBytes decides rows whose keys differ only in bytes that aren't valid UTF-8: each is
// decided on its own facts and its own related row, never another's.
func TestKeysDifferingInInvalidBytes(t *testing.T) {
	t.Parallel()

	policy := invalidBytesPolicy(t)

	folders := map[string]string{"f\xfe": "ada", "f\xff": "bob"}
	load := func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			id, _ := key["id"].(string)
			answers[index] = lamassu.AnswerOf(map[string]any{"id": id, "owner": folders[id]})
		}

		return answers, nil
	}
	shared := func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			answers[index] = lamassu.AnswerOf(key["id"] == "d\xfe")
		}

		return answers, nil
	}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{
			Facts: nil,
			Resources: map[string]lamassu.ResourceSources{
				"folder": {Load: load, Facts: nil},
				"doc":    {Load: nil, Facts: map[string]lamassu.BatchLoader{"shared": shared}},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	docs := []map[string]any{{"id": "d\xfe", "folder": "f\xfe"}, {"id": "d\xff", "folder": "f\xff"}}

	for _, view := range []string{"viaFolder", "viaShare"} {
		result, err := gate.Filter(t.Context(), "doc", docs, lamassu.Views{Required: []string{view}, Optional: nil})
		if err != nil {
			t.Fatal(err)
		}

		if len(result.Visible) != 1 || result.Visible[0]["id"] != "d\xfe" {
			t.Errorf("%s: ada sees %q, not only d\\xfe", view, result.Visible)
		}
	}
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
