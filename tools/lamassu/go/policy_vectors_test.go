package lamassu_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// readVectors reads a file of the shared test vectors, which the TypeScript implementation writes.
func readVectors(t *testing.T, name string, out any) {
	t.Helper()

	data, err := os.ReadFile(filepath.Join("..", "test-vectors", "data", name)) //nolint:gosec // A file of the vectors
	if err != nil {
		t.Fatal(err)
	}

	if err := json.Unmarshal(data, out); err != nil {
		t.Fatal(err)
	}
}

// errThrown is what a code rule with the `throw` behavior returns.
var errThrown = errors.New("thrown by the harness")

// codeRules builds a policy's code rules from the behaviors the vectors give them (SPEC.md section 11).
func codeRules(document map[string]any, behaviors map[string]map[string]string) lamassu.CodeRules {
	out := lamassu.CodeRules{}

	for resource, rules := range behaviors {
		out[resource] = map[string]lamassu.CodeRule{}

		for name, behavior := range rules {
			column, fact := firstDeclared(document, resource, name)
			out[resource][name] = codeBehavior(behavior, column, fact)
		}
	}

	return out
}

// firstDeclared finds the first column and fact a code rule declares, when the policy declares it.
func firstDeclared(document map[string]any, resource, name string) (string, string) {
	resources, _ := document["resources"].(map[string]any)
	declaration, _ := resources[resource].(map[string]any)
	codes, _ := declaration["code"].([]any)

	for _, code := range codes {
		code, _ := code.(map[string]any)
		if code["name"] != name {
			continue
		}

		column, fact := "", ""
		if columns, _ := code["columns"].([]any); len(columns) > 0 {
			column, _ = columns[0].(string)
		}

		if facts, _ := code["facts"].([]any); len(facts) > 0 {
			fact, _ = facts[0].(string)
		}

		return column, fact
	}

	return "", ""
}

func codeBehavior(behavior, column, fact string) lamassu.CodeRule {
	switch behavior {
	case "even":
		return func(row, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
			number, ok := row[column].(float64)

			return ok && number == float64(int64(number)) && int64(number)%2 == 0, nil
		}
	case "fact":
		return func(_, facts map[string]any, _ lamassu.RuleContext) (bool, error) {
			return facts[fact] == true, nil
		}
	default:
		return func(_, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
			return false, errThrown
		}
	}
}

type policiesFile struct {
	SpecVersion string                                  `json:"specVersion"`
	Policies    map[string]json.RawMessage              `json:"policies"`
	Code        map[string]map[string]map[string]string `json:"code"`
}

// readPolicies reads every policy of the vectors, defined with its code rules.
func readPolicies(t *testing.T) map[string]*lamassu.Policy {
	t.Helper()

	var file policiesFile

	readVectors(t, "policies.json", &file)

	if file.SpecVersion != lamassu.SpecVersion {
		t.Fatalf("vectors are for spec %s, not %s", file.SpecVersion, lamassu.SpecVersion)
	}

	out := map[string]*lamassu.Policy{}

	for policyID, raw := range file.Policies {
		var document map[string]any
		if err := json.Unmarshal(raw, &document); err != nil {
			t.Fatal(err)
		}

		policy, err := lamassu.ParsePolicy(raw, codeRules(document, file.Code[policyID]))
		if err != nil {
			t.Fatalf("policy %s: %v", policyID, err)
		}

		out[policyID] = policy
	}

	return out
}

// sameJSON compares a value with the vector's expectation as JSON values.
func sameJSON(t *testing.T, label string, got any, want json.RawMessage) {
	t.Helper()

	data, err := json.Marshal(got)
	if err != nil {
		t.Fatalf("%s: %v", label, err)
	}

	var gotValue, wantValue any

	if err := json.Unmarshal(data, &gotValue); err != nil {
		t.Fatalf("%s: %v", label, err)
	}

	if err := json.Unmarshal(want, &wantValue); err != nil {
		t.Fatalf("%s: %v", label, err)
	}

	if !reflect.DeepEqual(gotValue, wantValue) {
		t.Errorf("%s:\n got %s\nwant %s", label, data, want)
	}
}

func TestInvalidPolicies(t *testing.T) {
	t.Parallel()

	var file struct {
		InvalidPolicies []struct {
			Name   string                       `json:"name"`
			Policy json.RawMessage              `json:"policy"`
			Code   map[string]map[string]string `json:"code"`
			Error  struct {
				Kind lamassu.Kind `json:"kind"`
				Path string       `json:"path"`
			} `json:"error"`
		} `json:"invalidPolicies"`
	}

	readVectors(t, "invalid-policies.json", &file)

	for _, vector := range file.InvalidPolicies {
		t.Run(vector.Name, func(t *testing.T) {
			t.Parallel()

			var document map[string]any

			_ = json.Unmarshal(vector.Policy, &document) // A document that isn't an object reads as nil

			_, err := lamassu.ParsePolicy(vector.Policy, codeRules(document, vector.Code))

			var policyErr *lamassu.Error
			if !errors.As(err, &policyErr) {
				t.Fatalf("want a %s error at %s, got %v", vector.Error.Kind, vector.Error.Path, err)
			}

			if policyErr.Kind != vector.Error.Kind || policyErr.Path != vector.Error.Path {
				t.Errorf("want a %s error at %s, got %v", vector.Error.Kind, vector.Error.Path, err)
			}
		})
	}
}

func TestDescriptions(t *testing.T) {
	t.Parallel()

	policies := readPolicies(t)

	var file struct {
		Descriptions []struct {
			Policy      string          `json:"policy"`
			Description json.RawMessage `json:"description"`
		} `json:"descriptions"`
	}

	readVectors(t, "descriptions.json", &file)

	for _, vector := range file.Descriptions {
		t.Run(vector.Policy, func(t *testing.T) {
			t.Parallel()

			sameJSON(t, vector.Policy, policies[vector.Policy].Describe(), vector.Description)
		})
	}
}
