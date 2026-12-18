package lamassu_test

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// basePolicy is a valid policy using every part of the language, which the tests below break one place at a time.
const basePolicy = `{
	"lamassu": "0.3",
	"subject": "string",
	"facts": [
		{"name": "teams", "type": "set<string>"},
		{"name": "profile", "type": {"fields": {"level": "integer?"}, "nullable": true}}
	],
	"resources": {
		"folder": {
			"key": ["id"],
			"columns": {"id": "string", "ownerId": "string"},
			"immutable": [],
			"facts": [],
			"code": [],
			"views": {
				"main": {
					"columns": ["id", "ownerId"],
					"allow": [{"name": "owner", "condition": {"eq": [{"column": "ownerId"}, {"context": "subject"}]}}],
					"deny": [],
					"boundary": []
				}
			}
		},
		"item": {
			"key": ["id"],
			"columns": {
				"id": "string", "folderId": "string?", "tags": "set<string>", "level": "integer?",
				"status": "string", "done": "boolean", "createdAt": "timestamp"
			},
			"immutable": ["createdAt"],
			"facts": [
				{"name": "share", "key": ["id"], "type": {"fields": {"until": "timestamp?"}, "nullable": true},
					"relation": "keyAndSubject"},
				{"name": "labels", "key": ["id"], "type": "set<string>"}
			],
			"code": [{"name": "odd", "columns": ["level"], "facts": ["teams"]}],
			"views": {
				"main": {
					"columns": ["id", "status"],
					"allow": [
						{"name": "tagged", "condition": {"intersects": [{"column": "tags"}, {"fact": "teams"}]},
							"reason": "not-tagged"},
						{"name": "inFolder", "condition": {"visible": {"view": "folder.main", "via": ["folderId"]}}},
						{"name": "shared", "condition": {"and": [
							{"not": {"isNull": {"fact": "share"}}},
							{"gt": [{"fact": "share", "field": "until"}, {"context": "now"}]},
							{"in": [{"literal": "a"}, {"fact": "labels"}]},
							{"or": [{"const": true}, {"le": [{"column": "createdAt"}, {"literal": 5}]}]}
						]}}
					],
					"deny": [{"name": "odd", "condition": {"code": "odd"}}],
					"boundary": []
				}
			},
			"writes": {
				"target": "main",
				"references": {"folderId": {"allow": [], "deny": []}, "id": {"allow": [], "deny": []}},
				"groups": {
					"content": {"columns": ["tags", "level"], "rules": {"allow": [
						{"name": "was", "condition": {"eq": [{"after": "level"}, {"literal": 1}]}}
					], "deny": []}},
					"status": {"columns": ["status"], "transitions": [
						{"from": "open", "to": "done", "rules": {"allow": [], "deny": []}}
					]},
					"done": {"columns": ["done"], "transitions": [
						{"from": false, "to": true, "rules": {"allow": [], "deny": []}}
					]},
					"placement": {"columns": ["folderId"], "leave": {"allow": [], "deny": []},
						"enter": {"allow": [], "deny": []}}
				},
				"create": {"rules": {"allow": [], "deny": []}, "after": {"keepsVisible": "main"}},
				"update": {"allow": [], "deny": []},
				"delete": {"allow": [], "deny": []},
				"ops": {"edit": {"groups": ["content", "status"], "after": {"mayLoseVisibility": "handing off"}}},
				"upsert": {"scopedBy": "id"}
			}
		}
	}
}`

// remove marks a change that deletes the member at its path.
type removal struct{}

// change sets (or, with a removal, deletes) the value at a JSON pointer of the base policy.
type change struct {
	path  string
	value any
}

func baseDocument(t *testing.T) map[string]any {
	t.Helper()

	var document map[string]any
	if err := json.Unmarshal([]byte(basePolicy), &document); err != nil {
		t.Fatal(err)
	}

	return document
}

// applyChange sets or deletes the value at a pointer, whose parent exists.
func applyChange(t *testing.T, document any, edit change) {
	t.Helper()

	tokens := strings.Split(edit.path, "/")[1:]
	parent := document

	for _, token := range tokens[:len(tokens)-1] {
		parent = child(t, parent, token)
	}

	last := tokens[len(tokens)-1]

	switch container := parent.(type) {
	case map[string]any:
		if _, ok := edit.value.(removal); ok {
			delete(container, last)
		} else {
			container[last] = edit.value
		}
	case []any:
		index, err := strconv.Atoi(last)
		if err != nil {
			t.Fatal(err)
		}

		container[index] = edit.value
	default:
		t.Fatalf("%s has no parent", edit.path)
	}
}

func child(t *testing.T, parent any, token string) any {
	t.Helper()

	if object, ok := parent.(map[string]any); ok {
		return object[token]
	}

	index, err := strconv.Atoi(token)
	if err != nil {
		t.Fatal(err)
	}

	array, _ := parent.([]any)

	return array[index]
}

func odd(_, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
	return false, nil
}

func baseCode() lamassu.CodeRules {
	return lamassu.CodeRules{"item": {"odd": odd}}
}

func expectPolicyError(t *testing.T, err error, kind lamassu.Kind, path string) {
	t.Helper()

	var policyErr *lamassu.Error
	if !errors.As(err, &policyErr) || policyErr.Kind != kind || policyErr.Path != path {
		t.Fatalf("want a %s error at %q, got %v", kind, path, err)
	}

	sentinel := lamassu.ErrShape
	if kind == lamassu.KindMeaning {
		sentinel = lamassu.ErrMeaning
	}

	if !errors.Is(err, sentinel) || errors.Is(err, lamassu.ErrUsage) {
		t.Errorf("%v isn't only %s", err, kind)
	}

	if !strings.Contains(err.Error(), string(kind)) {
		t.Errorf("%q doesn't name its kind", err.Error())
	}
}

func TestBasePolicy(t *testing.T) {
	t.Parallel()

	if _, err := lamassu.ParsePolicy([]byte(basePolicy), baseCode()); err != nil {
		t.Fatal(err)
	}

	// A nil implementation is not given, even for a code rule nothing declares
	code := lamassu.CodeRules{"item": {"odd": odd, "unknown": nil}, "nowhere": {"unknown": nil}}
	if _, err := lamassu.DefinePolicy(baseDocument(t), code); err != nil {
		t.Fatal(err)
	}
}

// TestNumbers checks a number is an integer when its nearest double is whole and safe, however it is written or
// typed (SPEC.md section 2, "Numbers").
func TestNumbers(t *testing.T) {
	t.Parallel()

	literal := "/resources/folder/views/main/allow/0/condition"
	integers := []any{
		int(1), int8(1), int16(1), int32(1), int64(1), uint(1), uint8(1), uint16(1), uint32(1),
		uint64(1), float32(1), float64(1), json.Number("1e3"), json.Number("1.0"),
	}

	for _, number := range integers {
		document := baseDocument(t)
		applyChange(t, document, change{literal, map[string]any{"eq": []any{
			map[string]any{"literal": number}, map[string]any{"literal": float64(2)},
		}}})

		if _, err := lamassu.DefinePolicy(document, baseCode()); err != nil {
			t.Errorf("%T %v: %v", number, number, err)
		}
	}

	others := []any{
		int64(1 << 60), uint64(1 << 60), float64(1.5), json.Number("1e400"), json.Number("x"), nil,
		map[string]any{},
	}
	for _, number := range others {
		document := baseDocument(t)
		applyChange(t, document, change{literal + "/eq/0", map[string]any{"literal": number}})

		_, err := lamassu.DefinePolicy(document, baseCode())
		expectPolicyError(t, err, lamassu.KindShape, literal+"/eq/0/literal")
	}
}

func TestParseErrors(t *testing.T) {
	t.Parallel()

	for _, test := range []struct {
		text string
		path string
	}{
		{`{`, ""},
		{`{"a": 1`, ""},
		{`[1,`, ""},
		{`[1`, ""},
		{`{"a": [{"b": }]}`, ""},
		{`{"a": [{"b": 1, "b": 2}]}`, "/a/0"},
		{`{} {}`, ""},
		{`{"a": 1, "a": 2}`, ""},
		{`{"resources": {"x/y": {"k": 1, "k": 1}}}`, "/resources/x~1y"},
		{`[]`, ""},
	} {
		_, err := lamassu.ParsePolicy([]byte(test.text), nil)
		expectPolicyError(t, err, lamassu.KindShape, test.path)
	}
}

type policyErrorCase struct {
	name    string
	changes []change
	kind    lamassu.Kind
	path    string
}

// policyErrorCases break the base policy one place at a time, for each error the checks can find.
//
//nolint:funlen,maintidx // One table of cases
func policyErrorCases() []policyErrorCase {
	item := "/resources/item"
	view := item + "/views/main"
	allow := view + "/allow/0/condition"
	writes := item + "/writes"

	return []policyErrorCase{
		{"missing key", []change{{"/subject", removal{}}}, lamassu.KindShape, ""},
		{"extra key", []change{{"/extra", true}}, lamassu.KindShape, ""},
		{"subject", []change{{"/subject", "uuid"}}, lamassu.KindShape, "/subject"},
		{"facts not a list", []change{{"/facts", map[string]any{}}}, lamassu.KindShape, "/facts"},
		{"empty key", []change{{item + "/key", []any{}}}, lamassu.KindShape, item + "/key"},
		{"key twice", []change{{item + "/key", []any{"id", "id"}}}, lamassu.KindShape, item + "/key"},
		{"key not a name", []change{{item + "/key", []any{1}}}, lamassu.KindShape, item + "/key/0"},
		{"columns not an object", []change{{item + "/columns", []any{}}}, lamassu.KindShape, item + "/columns"},
		{"column type", []change{{item + "/columns/level", "float"}}, lamassu.KindShape, item + "/columns/level"},
		{"record fields", []change{{"/facts/1/type/fields", true}}, lamassu.KindShape, "/facts/1/type/fields"},
		{"record nullable", []change{{"/facts/1/type/nullable", "yes"}}, lamassu.KindShape, "/facts/1/type/nullable"},
		{"record field", []change{{"/facts/1/type/fields/level", 1}}, lamassu.KindShape, "/facts/1/type/fields/level"},
		{"resource not an object", []change{{"/resources/folder", 1}}, lamassu.KindShape, "/resources/folder"},
		{"operand not an object", []change{{allow + "/intersects/0", 1}}, lamassu.KindShape, allow + "/intersects/0"},
		{
			"operand key",
			[]change{{allow + "/intersects/0", map[string]any{"row": "x"}}},
			lamassu.KindShape,
			allow + "/intersects/0",
		},
		{
			"operand extra key",
			[]change{{allow + "/intersects/0", map[string]any{"column": "x", "fact": "y"}}},
			lamassu.KindShape, allow + "/intersects/0",
		},
		{
			"field name",
			[]change{{view + "/allow/2/condition/and/1/gt/0/field", "1"}},
			lamassu.KindShape,
			view + "/allow/2/condition/and/1/gt/0/field",
		},
		{
			"context",
			[]change{{allow + "/intersects/0", map[string]any{"context": "time"}}},
			lamassu.KindShape,
			allow + "/intersects/0/context",
		},
		{
			"after name",
			[]change{{allow + "/intersects/0", map[string]any{"after": 1}}},
			lamassu.KindShape,
			allow + "/intersects/0/after",
		},
		{"condition not an object", []change{{allow, 1}}, lamassu.KindShape, allow},
		{"condition key", []change{{allow, map[string]any{"xor": []any{}}}}, lamassu.KindShape, allow},
		{"const", []change{{allow, map[string]any{"const": 1}}}, lamassu.KindShape, allow + "/const"},
		{"empty and", []change{{allow, map[string]any{"and": []any{}}}}, lamassu.KindShape, allow + "/and"},
		{"and not a list", []change{{allow, map[string]any{"and": true}}}, lamassu.KindShape, allow + "/and"},
		{"not", []change{{allow, map[string]any{"not": 1}}}, lamassu.KindShape, allow + "/not"},
		{"code name", []change{{allow, map[string]any{"code": "1"}}}, lamassu.KindShape, allow + "/code"},
		{"isNull", []change{{allow, map[string]any{"isNull": 1}}}, lamassu.KindShape, allow + "/isNull"},
		{
			"visible not an object",
			[]change{{view + "/allow/1/condition/visible", 1}},
			lamassu.KindShape,
			view + "/allow/1/condition/visible",
		},
		{
			"view id",
			[]change{{view + "/allow/1/condition/visible/view", "folder"}},
			lamassu.KindShape,
			view + "/allow/1/condition/visible/view",
		},
		{
			"via",
			[]change{{view + "/allow/1/condition/visible/via", []any{}}},
			lamassu.KindShape,
			view + "/allow/1/condition/visible/via",
		},
		{
			"three operands",
			[]change{{allow + "/intersects", []any{1, 2, 3}}},
			lamassu.KindShape,
			allow + "/intersects",
		},
		{"operands not a list", []change{{allow + "/intersects", 1}}, lamassu.KindShape, allow + "/intersects"},
		{"rule name", []change{{view + "/allow/0/name", "1"}}, lamassu.KindShape, view + "/allow/0/name"},
		{"rules not a list", []change{{view + "/allow", 1}}, lamassu.KindShape, view + "/allow"},
		{"view not an object", []change{{view, 1}}, lamassu.KindShape, view},
		{"code not an object", []change{{item + "/code/0", 1}}, lamassu.KindShape, item + "/code/0"},
		{
			"code columns",
			[]change{{item + "/code/0/columns", []any{"1"}}},
			lamassu.KindShape,
			item + "/code/0/columns/0",
		},
		{"row fact not an object", []change{{item + "/facts/0", 1}}, lamassu.KindShape, item + "/facts/0"},
		{
			"transition end",
			[]change{{writes + "/groups/status/transitions/0/from", 1.5}},
			lamassu.KindShape,
			writes + "/groups/status/transitions/0/from",
		},
		{
			"transition not an object",
			[]change{{writes + "/groups/status/transitions/0", 1}},
			lamassu.KindShape,
			writes + "/groups/status/transitions/0",
		},
		{
			"transitions not a list",
			[]change{{writes + "/groups/status/transitions", 1}},
			lamassu.KindShape,
			writes + "/groups/status/transitions",
		},
		{
			"group not an object",
			[]change{{writes + "/groups/content", 1}},
			lamassu.KindShape,
			writes + "/groups/content",
		},
		{
			"move",
			[]change{{writes + "/groups/placement/enter", removal{}}},
			lamassu.KindShape,
			writes + "/groups/placement",
		},
		{
			"must read",
			[]change{{writes + "/create/after/keepsVisible", "1"}},
			lamassu.KindShape,
			writes + "/create/after/keepsVisible",
		},
		{"after", []change{{writes + "/create/after", 1}}, lamassu.KindShape, writes + "/create/after"},
		{
			"lose visibility",
			[]change{{writes + "/ops/edit/after", map[string]any{"mayLoseVisibility": 1}}},
			lamassu.KindShape, writes + "/ops/edit/after/mayLoseVisibility",
		},
		{"lose visibility extra", []change{{writes + "/ops/edit/after", map[string]any{
			"mayLoseVisibility": "x", "keepsVisible": "main",
		}}}, lamassu.KindShape, writes + "/ops/edit/after"},
		{
			"upsert",
			[]change{{writes + "/upsert", map[string]any{"scopedBy": 1}}},
			lamassu.KindShape,
			writes + "/upsert/scopedBy",
		},
		{
			"op groups",
			[]change{{writes + "/ops/edit/groups", []any{}}},
			lamassu.KindShape,
			writes + "/ops/edit/groups",
		},

		{"views column", []change{{item + "/columns/views", "string"}}, lamassu.KindMeaning, item + "/columns/views"},
		{
			"key column missing",
			[]change{{"/resources/folder/key", []any{"nope"}}},
			lamassu.KindMeaning,
			"/resources/folder/key/0",
		},
		{"key column nullable", []change{{item + "/key", []any{"level"}}}, lamassu.KindMeaning, item + "/key/0"},
		{
			"immutable missing",
			[]change{{item + "/immutable", []any{"nope"}}},
			lamassu.KindMeaning,
			item + "/immutable/0",
		},
		{
			"row fact named like a viewer fact",
			[]change{{item + "/facts/1/name", "teams"}},
			lamassu.KindMeaning,
			item + "/facts/1/name",
		},
		{
			"row fact keyed by a set",
			[]change{{item + "/facts/1/key", []any{"tags"}}},
			lamassu.KindMeaning,
			item + "/facts/1/key/0",
		},
		{
			"code rule fact",
			[]change{{item + "/code/0/facts", []any{"nope"}}},
			lamassu.KindMeaning,
			item + "/code/0/facts/0",
		},
		{
			"view column",
			[]change{{view + "/columns", []any{"id", "nope"}}},
			lamassu.KindMeaning,
			view + "/columns/1",
		},
		{"viewer fact twice", []change{{"/facts/1/name", "teams"}}, lamassu.KindMeaning, "/facts/1/name"},
		{
			"unknown code rule",
			[]change{{view + "/deny/0/condition/code", "nope"}},
			lamassu.KindMeaning,
			view + "/deny/0/condition/code",
		},
		{
			"unknown fact",
			[]change{{allow + "/intersects/1/fact", "nope"}},
			lamassu.KindMeaning,
			allow + "/intersects/1/fact",
		},
		{
			"unknown fact in a part",
			[]change{{view + "/allow/2/condition/and/1/gt/0/fact", "nope"}},
			lamassu.KindMeaning, view + "/allow/2/condition/and/1/gt/0/fact",
		},
		{
			"unknown resource",
			[]change{{view + "/allow/1/condition/visible/view", "nope.main"}},
			lamassu.KindMeaning,
			view + "/allow/1/condition/visible/view",
		},
		{
			"unknown view",
			[]change{{view + "/allow/1/condition/visible/view", "folder.nope"}},
			lamassu.KindMeaning,
			view + "/allow/1/condition/visible/view",
		},
		{
			"unknown via",
			[]change{{view + "/allow/1/condition/visible/via", []any{"nope"}}},
			lamassu.KindMeaning,
			view + "/allow/1/condition/visible/via/0",
		},
		{
			"via count",
			[]change{{view + "/allow/1/condition/visible/via", []any{"folderId", "status"}}},
			lamassu.KindMeaning, view + "/allow/1/condition/visible/via",
		},
		{
			"via type",
			[]change{{view + "/allow/1/condition/visible/via", []any{"level"}}},
			lamassu.KindMeaning,
			view + "/allow/1/condition/visible/via/0",
		},
		{
			"field of a set",
			[]change{{allow + "/intersects/1/field", "x"}},
			lamassu.KindMeaning,
			allow + "/intersects/1/field",
		},
		{
			"missing field",
			[]change{{view + "/allow/2/condition/and/1/gt/0/field", "nope"}},
			lamassu.KindMeaning,
			view + "/allow/2/condition/and/1/gt/0/field",
		},
		{"isNull field", []change{{view + "/allow/2/condition/and/0/not/isNull", map[string]any{
			"fact": "teams", "field": "x",
		}}}, lamassu.KindMeaning, view + "/allow/2/condition/and/0/not/isNull/field"},
		{
			"left operand",
			[]change{{allow + "/intersects/0", map[string]any{"fact": "teams", "field": "x"}}},
			lamassu.KindMeaning, allow + "/intersects/0/field",
		},
		{
			"left record",
			[]change{{allow + "/intersects/0", map[string]any{"fact": "share"}}},
			lamassu.KindMeaning,
			allow + "/intersects/0",
		},
		{
			"right record",
			[]change{{allow + "/intersects/1", map[string]any{"fact": "profile"}}},
			lamassu.KindMeaning,
			allow + "/intersects/1",
		},
		{"in of a set", []change{{allow, map[string]any{"in": []any{
			map[string]any{"column": "tags"}, map[string]any{"fact": "teams"},
		}}}}, lamassu.KindMeaning, allow + "/in"},
		{"in of another type", []change{{allow, map[string]any{"in": []any{
			map[string]any{"column": "level"}, map[string]any{"fact": "teams"},
		}}}}, lamassu.KindMeaning, allow + "/in"},
		{
			"intersects a scalar",
			[]change{{allow + "/intersects/0", map[string]any{"column": "status"}}},
			lamassu.KindMeaning, allow + "/intersects",
		},
		{
			"intersects another type",
			[]change{{allow + "/intersects/0", map[string]any{"literal": []any{1}}}},
			lamassu.KindMeaning, allow + "/intersects",
		},
		{"compares an empty set", []change{{allow, map[string]any{"eq": []any{
			map[string]any{"literal": []any{}}, map[string]any{"column": "status"},
		}}}}, lamassu.KindMeaning, allow + "/eq"},
		{
			"isNull never null",
			[]change{{allow, map[string]any{"isNull": map[string]any{"literal": "a"}}}},
			lamassu.KindMeaning, allow + "/isNull",
		},
		{"orders booleans", []change{{allow, map[string]any{"lt": []any{
			map[string]any{"column": "done"}, map[string]any{"literal": true},
		}}}}, lamassu.KindMeaning, allow + "/lt"},
		{"code without implementation", []change{{"/resources/folder/code", []any{map[string]any{
			"name": "x", "columns": []any{}, "facts": []any{},
		}}}}, lamassu.KindMeaning, "/resources/folder/code/0"},
		{
			"reference column",
			[]change{{writes + "/references/nope", map[string]any{"allow": []any{}, "deny": []any{}}}},
			lamassu.KindMeaning, writes + "/references/nope",
		},
		{
			"group column",
			[]change{{writes + "/groups/content/columns", []any{"nope"}}},
			lamassu.KindMeaning,
			writes + "/groups/content/columns/0",
		},
		{
			"transition to",
			[]change{{writes + "/groups/status/transitions/0/to", true}},
			lamassu.KindMeaning,
			writes + "/groups/status/transitions/0/to",
		},
		{
			"create must read",
			[]change{{writes + "/create/after/keepsVisible", "nope"}},
			lamassu.KindMeaning,
			writes + "/create/after/keepsVisible",
		},
		{"allow rules twice", []change{{writes + "/update/allow", []any{
			map[string]any{"name": "a", "condition": map[string]any{"const": true}},
			map[string]any{"name": "a", "condition": map[string]any{"const": true}},
		}}}, lamassu.KindMeaning, writes + "/update/allow/1/name"},
		{"write rule fact", []change{{writes + "/delete/deny", []any{
			map[string]any{"name": "a", "condition": map[string]any{"isNull": map[string]any{"fact": "nope"}}},
		}}}, lamassu.KindMeaning, writes + "/delete/deny/0/condition/isNull/fact"},
	}
}

func TestPolicyErrors(t *testing.T) {
	t.Parallel()

	for _, test := range policyErrorCases() {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			document := baseDocument(t)
			for _, edit := range test.changes {
				applyChange(t, document, edit)
			}

			_, err := lamassu.DefinePolicy(document, baseCode())
			expectPolicyError(t, err, test.kind, test.path)
		})
	}
}

func TestErrorMessages(t *testing.T) {
	t.Parallel()

	_, err := lamassu.ParsePolicy([]byte(`[]`), nil)
	if got := err.Error(); got != "lamassu shape error at /: must be an object" {
		t.Errorf("got %q", got)
	}

	usage := &lamassu.Error{Kind: lamassu.KindUsage, Path: "", Message: "no", Verdicts: nil, Cause: nil}
	if got := usage.Error(); got != "lamassu usage error: no" {
		t.Errorf("got %q", got)
	}

	verdict := lamassu.Verdict{
		Resource: "item", Key: map[string]any{"id": "a"}, View: "main", Decision: "deny",
		DecidedBy: lamassu.DecidedBy{Kind: "no-allow", Rule: ""}, Definite: true, Tier: 0, Rules: nil, Reasons: nil,
	}
	denied := &lamassu.Error{Kind: lamassu.KindDenied, Path: "", Message: "", Cause: nil, Verdicts: []lamassu.Verdict{
		verdict, verdict, verdict, verdict,
	}}

	want := `lamassu denied: 4 of the required rows and views: item.main {"id":"a"}, item.main {"id":"a"}, ` +
		`item.main {"id":"a"}, ...`
	if got := denied.Error(); got != want {
		t.Errorf("got %q", got)
	}

	if !errors.Is(denied, lamassu.ErrDenied) || errors.Is(denied, usage) {
		t.Error("a denied error is only ErrDenied")
	}
}
