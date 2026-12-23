package lamassu_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"unicode/utf16"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// vectorsDir holds the test vectors the tests run. The interop e2e, e2e/lamassu-interop, runs the same tests on vectors
// it generates.
//
//nolint:gochecknoglobals // Flags are parsed before any test runs
var vectorsDir = flag.String("vectors", filepath.Join("..", "test-vectors", "data"), "the directory of the test vectors")

// readVectors reads a file of the test vectors, which the TypeScript implementation writes.
func readVectors(t *testing.T, name string, out any) {
	t.Helper()

	data, err := os.ReadFile(filepath.Join(*vectorsDir, name)) //nolint:gosec // A file of the vectors
	if err != nil {
		t.Fatal(err)
	}

	if err := decodeVector(markLoneSurrogates(data), out); err != nil {
		t.Fatal(err)
	}
}

// loneSurrogateMark stands for a lone surrogate escape while encoding/json decodes the vectors, since it would make
// U+FFFD of one: U+10FFFF, a noncharacter no vector holds, then the escape's four hex digits. The vectors write a string
// that isn't well-formed as such an escape (SPEC.md section 11), and the harness hands the gate the bytes UTF-8's
// pattern gives the surrogate, which aren't valid UTF-8, as ParsePolicy reads it.
const loneSurrogateMark = "\U0010FFFF"

// markLoneSurrogates rewrites each lone surrogate escape in JSON text as the mark. A backslash only appears in a
// string, so the text is scanned as a whole.
func markLoneSurrogates(data []byte) []byte {
	out := make([]byte, 0, len(data))

	for index := 0; index < len(data); index++ {
		if data[index] != '\\' || data[index+1] != 'u' {
			if data[index] == '\\' {
				out = append(out, data[index])
				index++
			}

			out = append(out, data[index])

			continue
		}

		width := escapeWidth(data[index:])
		if width == 0 {
			out = append(out, `\udbff\udfff`...)
			out = append(out, data[index+2:index+6]...)
			width = 6
		} else {
			out = append(out, data[index:index+width]...)
		}

		index += width - 1
	}

	return out
}

// escapeWidth is the length of the `\u` escape text starts with, or of the surrogate pair it starts, or 0 when it is a
// lone surrogate.
func escapeWidth(text []byte) int {
	unit := hexOf(text[2:6])
	if !utf16.IsSurrogate(unit) {
		return 6
	}

	if unit < 0xDC00 && len(text) >= 12 && text[6] == '\\' && text[7] == 'u' {
		if low := hexOf(text[8:12]); low >= 0xDC00 && low <= 0xDFFF {
			return 12
		}
	}

	return 0
}

func hexOf(digits []byte) rune {
	unit, _ := strconv.ParseUint(string(digits), 16, 16) // Valid JSON has four hex digits after a `\u`

	return rune(unit)
}

// decodeVector decodes vector JSON, already marked, turning each mark back into the bytes of its lone surrogate.
func decodeVector(data []byte, out any) error {
	if err := json.Unmarshal(data, out); err != nil {
		return err //nolint:wrapcheck // The harness only fails on it
	}

	unmarkStrings(reflect.ValueOf(out))

	return nil
}

// unmarkStrings rewrites, in place, every string a decoded value holds.
func unmarkStrings(value reflect.Value) {
	if unmark, ok := unmarkers()[value.Kind()]; ok {
		unmark(value)
	}
}

// unmarkers rewrite the strings of each kind of value that can hold one.
func unmarkers() map[reflect.Kind]func(reflect.Value) {
	return map[reflect.Kind]func(reflect.Value){
		reflect.Pointer: func(value reflect.Value) { unmarkStrings(value.Elem()) },
		reflect.Interface: func(value reflect.Value) {
			if !value.IsNil() {
				value.Set(unmarkedCopy(value.Elem()))
			}
		},
		reflect.Struct: func(value reflect.Value) {
			for index := range value.NumField() {
				unmarkStrings(value.Field(index))
			}
		},
		reflect.Slice: func(value reflect.Value) {
			for index := range value.Len() {
				unmarkStrings(value.Index(index))
			}
		},
		reflect.Map: func(value reflect.Value) {
			for _, key := range value.MapKeys() {
				value.SetMapIndex(key, unmarkedCopy(value.MapIndex(key)))
			}
		},
		reflect.String: func(value reflect.Value) {
			if value.CanSet() {
				value.SetString(unmarked(value.String()))
			}
		},
	}
}

// unmarkedCopy is a settable copy of a value a map or an interface holds, its strings rewritten.
func unmarkedCopy(value reflect.Value) reflect.Value {
	out := reflect.New(value.Type()).Elem()
	out.Set(value)
	unmarkStrings(out)

	return out
}

func unmarked(text string) string {
	before, after, found := strings.Cut(text, loneSurrogateMark)
	if !found {
		return text
	}

	unit := hexOf([]byte(after[:4]))

	//nolint:gosec // A surrogate's bits, by UTF-8's pattern for three bytes: each byte is under 0x100
	return before + string([]byte{0xE0 | byte(unit>>12), 0x80 | byte(unit>>6&0x3F), 0x80 | byte(unit&0x3F)}) +
		unmarked(after[4:])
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

			// The policy's text as the vectors write it, each lone surrogate an escape again, for ParsePolicy to read
			text := bytes.ReplaceAll(vector.Policy, []byte(`\udbff\udfff`), []byte(`\u`))

			_, err := lamassu.ParsePolicy(text, codeRules(document, vector.Code))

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
