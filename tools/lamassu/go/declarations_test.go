package lamassu_test

import (
	"encoding/json"
	"slices"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// TestDeclarationsMatchVectors reads back every key and fact of every vector policy, and writes each with the builder
// to compare it with the document's.
func TestDeclarationsMatchVectors(t *testing.T) {
	t.Parallel()

	var file policiesFile

	readVectors(t, "policies.json", &file)

	for name, policy := range readPolicies(t) {
		var document struct {
			Facts     []json.RawMessage `json:"facts"`
			Resources map[string]struct {
				Key   []string          `json:"key"`
				Facts []json.RawMessage `json:"facts"`
			} `json:"resources"`
		}
		if err := json.Unmarshal(file.Policies[name], &document); err != nil {
			t.Fatal(err)
		}

		for _, raw := range document.Facts {
			fact, ok := policy.ViewerFact(factName(t, raw))
			built := lamassu.BuildPolicy(lamassu.PolicyInput{Subject: "", Facts: []lamassu.FactInput{fact}, Resources: nil})
			sameJSON(t, name, firstOf(built["facts"]), raw)

			if !ok {
				t.Errorf("%s: %s not found", name, raw)
			}
		}

		for resourceName, resource := range document.Resources {
			if key, _ := policy.KeyColumns(resourceName); !slices.Equal(key, resource.Key) {
				t.Errorf("%s.%s: key %v, not %v", name, resourceName, key, resource.Key)
			}

			for _, raw := range resource.Facts {
				fact, ok := policy.RowFact(resourceName, factName(t, raw))
				if !ok {
					t.Errorf("%s.%s: %s not found", name, resourceName, raw)
				}

				sameJSON(t, name+"."+resourceName, rowFactDocument(fact), raw)
			}
		}
	}
}

func factName(t *testing.T, raw json.RawMessage) string {
	t.Helper()

	var fact struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &fact); err != nil {
		t.Fatal(err)
	}

	return fact.Name
}

func firstOf(list any) any {
	items, _ := list.([]any)

	return items[0]
}

// rowFactDocument writes a row fact's declaration as the builder does.
//
//nolint:exhaustruct_v5 // Only the fact is written
func rowFactDocument(fact lamassu.RowFactInput) any {
	built := lamassu.BuildPolicy(lamassu.PolicyInput{Resources: map[string]lamassu.ResourceInput{
		"resource": {Facts: []lamassu.RowFactInput{fact}},
	}})
	resources, _ := built["resources"].(map[string]any)
	resource, _ := resources["resource"].(map[string]any)

	return firstOf(resource["facts"])
}

func TestDeclarationsAreCopies(t *testing.T) {
	t.Parallel()

	policy := readPolicies(t)["domain"]

	key, _ := policy.KeyColumns("document")
	key[0] = "changed"

	fact, _ := policy.RowFact("document", "share")
	fact.Key[0] = "changed"
	record, _ := fact.Type.(lamassu.RecordType)
	record.Fields["views"] = "changed"

	viewer, _ := policy.ViewerFact("memberWorkspaces")
	viewer.Type = lamassu.TypeString

	again, _ := policy.KeyColumns("document")
	share, _ := policy.RowFact("document", "share")
	fresh, _ := share.Type.(lamassu.RecordType)
	member, _ := policy.ViewerFact("memberWorkspaces")

	if again[0] != "id" || share.Key[0] != "id" || fresh.Fields["views"] != lamassu.TypeStringSet ||
		member.Type != lamassu.TypeStringSet {
		t.Errorf("a change reached the policy: %v %v %v %v", again, share.Key, fresh.Fields, member.Type)
	}
}

func TestDeclarationsNotFound(t *testing.T) {
	t.Parallel()

	policy := readPolicies(t)["domain"]

	if key, ok := policy.KeyColumns("nothing"); ok || key != nil {
		t.Errorf("KeyColumns of a missing resource: %v, %v", key, ok)
	}

	if _, ok := policy.ViewerFact("nothing"); ok {
		t.Error("ViewerFact found a missing fact")
	}

	if _, ok := policy.RowFact("nothing", "share"); ok {
		t.Error("RowFact found a fact of a missing resource")
	}

	if _, ok := policy.RowFact("document", "nothing"); ok {
		t.Error("RowFact found a missing fact")
	}
}
