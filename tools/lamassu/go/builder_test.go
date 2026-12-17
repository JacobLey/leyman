package lamassu_test

import (
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// builtVectors are the vector policies rebuilt with the builder: a read-heavy one, one with writes, one with code
// rules, and one with an integer subject and integer literals.
func builtVectors() map[string]func() map[string]any {
	return map[string]func() map[string]any{
		"domain":    domainPolicy,
		"writes":    writesPolicy,
		"code":      codePolicy,
		"relations": relationsPolicy,
	}
}

func TestBuilderMatchesVectors(t *testing.T) {
	t.Parallel()

	var file policiesFile

	readVectors(t, "policies.json", &file)

	for name, build := range builtVectors() {
		document := build()
		sameJSON(t, name, document, file.Policies[name])

		if _, err := lamassu.DefinePolicy(document, codeRules(document, file.Code[name])); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// kitchenSink is a policy that uses every constructor of the builder, each kind of literal, and each kind of group and
// after.
//
//nolint:exhaustruct_v5,funlen // Fields a document leaves out are left out here too; one policy, written out whole
func kitchenSink() (map[string]any, lamassu.CodeRules) {
	open := lamassu.Rule{Name: "open", Condition: lamassu.Is(lamassu.Col("open"))}
	owner := lamassu.Rule{Name: "owner", Condition: lamassu.Eq(lamassu.Col("owner"), lamassu.Subject()), Reason: "not-yours"}
	anyone := lamassu.Rule{Name: "anyone", Condition: lamassu.Constant(true)}
	inOrg := lamassu.Rule{Name: "inOrg", Condition: lamassu.Visible("org.main", "orgId")}
	only := func(rule lamassu.Rule) lamassu.RuleSetInput {
		return lamassu.RuleSetInput{Allow: []lamassu.Rule{rule}}
	}

	document := lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: lamassu.TypeInteger,
		Facts: []lamassu.FactInput{
			{Name: "tags", Type: lamassu.TypeStringSet},
			{Name: "level", Type: lamassu.TypeInteger},
			{Name: "profile", Type: lamassu.RecordType{
				Fields: map[string]lamassu.ValueType{"name": lamassu.TypeString.Nullable()}, Nullable: true,
			}},
		},
		Resources: map[string]lamassu.ResourceInput{
			"org": {
				Key:     []string{"id"},
				Columns: map[string]lamassu.ValueType{"id": lamassu.TypeInteger, "open": lamassu.TypeBoolean},
				Views:   map[string]lamassu.ViewInput{"main": {Columns: []string{"id"}, Allow: []lamassu.Rule{open}}},
			},
			"item": {
				Key: []string{"orgId", "id"},
				Columns: map[string]lamassu.ValueType{
					"orgId": lamassu.TypeInteger, "id": lamassu.TypeInteger, "owner": lamassu.TypeInteger,
					"stage": lamassu.TypeString, "rank": lamassu.TypeInteger, "level": lamassu.TypeInteger,
					"done": lamassu.TypeBoolean, "size": lamassu.TypeInteger.Nullable(), "tags": lamassu.TypeStringSet,
					"nums": lamassu.TypeIntegerSet, "at": lamassu.TypeTimestamp, "place": lamassu.TypeString,
				},
				Immutable: []string{"owner"},
				Facts: []lamassu.RowFactInput{
					{Name: "grant", Key: []string{"orgId", "id"}, Relation: "keyAndSubject", Type: lamassu.RecordType{
						Fields: map[string]lamassu.ValueType{"until": lamassu.TypeTimestamp.Nullable()}, Nullable: true,
					}},
					{Name: "held", Key: []string{"orgId"}, Type: lamassu.TypeBoolean, Relation: "key"},
					{Name: "score", Key: []string{"id"}, Type: lamassu.TypeInteger},
				},
				Code: []lamassu.CodeInput{{Name: "even", Columns: []string{"rank"}, Facts: []string{"score"}}},
				Views: map[string]lamassu.ViewInput{
					"main": {
						Columns: []string{"orgId", "id", "stage"},
						Allow: []lamassu.Rule{owner, inOrg, {Name: "every", Condition: lamassu.And(
							lamassu.Ne(lamassu.Col("stage"), lamassu.Literal("gone")),
							lamassu.Lt(lamassu.Col("rank"), lamassu.Literal(10)),
							lamassu.Le(lamassu.Col("at"), lamassu.Now()),
							lamassu.Gt(lamassu.Fact("score"), lamassu.Literal(int64(4))),
							lamassu.Ge(lamassu.Col("level"), lamassu.Fact("level")),
							lamassu.In(lamassu.Col("rank"), lamassu.Literal([]int{1, 2})),
							lamassu.Intersects(lamassu.Col("nums"), lamassu.Literal([]int64{3})),
							lamassu.Intersects(lamassu.Col("tags"), lamassu.Literal([]string{"a"})),
							lamassu.In(lamassu.Literal("a"), lamassu.Fact("tags")),
							lamassu.Not(lamassu.Intersects(lamassu.Col("tags"), lamassu.Literal([]string{}))),
							lamassu.Or(
								lamassu.IsNull(lamassu.FactField("grant", "until")),
								lamassu.Not(lamassu.Eq(lamassu.FactField("profile", "name"), lamassu.Literal("x"))),
							),
							lamassu.Eq(lamassu.Col("done"), lamassu.Literal(false)),
							lamassu.UnsafeCode("even"),
						)}},
						Deny:     []lamassu.Rule{{Name: "held", Condition: lamassu.Is(lamassu.Fact("held")), Reason: "held"}},
						Boundary: []lamassu.Rule{owner},
					},
				},
				Writes: &lamassu.WritesInput{
					Target:     "main",
					References: map[string]lamassu.RuleSetInput{"orgId": only(inOrg)},
					Groups: map[string]lamassu.Group{
						"stage": lamassu.TransitionGroup[string]{Columns: []string{"stage"}, Transitions: []lamassu.Transition[string]{
							{From: "new", To: "done", Rules: lamassu.RuleSetInput{
								Allow: []lamassu.Rule{owner},
								Deny: []lamassu.Rule{{
									Name: "lowered", Condition: lamassu.Lt(lamassu.After("rank"), lamassu.Col("rank")),
								}},
							}},
						}},
						"rank":  lamassu.TransitionGroup[int]{Columns: []string{"rank"}, Transitions: []lamassu.Transition[int]{{From: 1, To: 2, Rules: only(owner)}}},
						"level": lamassu.TransitionGroup[int64]{Columns: []string{"level"}, Transitions: []lamassu.Transition[int64]{{From: 1, To: 2, Rules: only(owner)}}},
						"done":  lamassu.TransitionGroup[bool]{Columns: []string{"done"}, Transitions: []lamassu.Transition[bool]{{From: false, To: true, Rules: only(owner)}}},
						"body":  lamassu.RuleGroup{Columns: []string{"size", "tags", "nums", "at"}, Rules: only(owner)},
						"place": lamassu.MoveGroup{Columns: []string{"place"}, Leave: only(owner), Enter: only(anyone)},
					},
					Create: lamassu.CreateInput{Rules: only(owner), After: lamassu.KeepsVisible("main")},
					Update: only(owner),
					Delete: only(owner),
					Ops: map[string]lamassu.OpInput{
						"edit": {Groups: []string{"body", "stage", "rank", "level", "done"}, After: lamassu.KeepsVisible("main")},
						"move": {Groups: []string{"place"}, After: lamassu.MayLoseVisibility("moving it may hide it")},
					},
					Upsert: &lamassu.UpsertInput{ScopedBy: "orgId"},
				},
			},
		},
	})

	even := func(map[string]any, map[string]any, lamassu.RuleContext) (bool, error) { return true, nil }

	return document, lamassu.CodeRules{"item": {"even": even}}
}

func TestBuilderKitchenSink(t *testing.T) {
	t.Parallel()

	document, code := kitchenSink()
	if _, err := lamassu.DefinePolicy(document, code); err != nil {
		t.Fatal(err)
	}
}

// TestBuilderCoversVectors walks every vector policy, collecting each kind of node and the keys it uses, and fails on
// one the kitchen sink doesn't write: a node kind new to SPEC.md fails here until the builder has a constructor for it
// and the kitchen sink uses it.
func TestBuilderCoversVectors(t *testing.T) {
	t.Parallel()

	var file policiesFile

	readVectors(t, "policies.json", &file)

	used := nodeKinds{}

	for _, raw := range file.Policies {
		var document any
		if err := json.Unmarshal(raw, &document); err != nil {
			t.Fatal(err)
		}

		used.policy(document)
	}

	document, _ := kitchenSink()
	built := nodeKinds{}
	built.policy(roundTrip(t, document))

	for _, kind := range slices.Sorted(maps.Keys(used)) {
		if !built[kind] {
			t.Errorf("the vectors use %s, which the kitchen sink doesn't write", kind)
		}
	}
}

func roundTrip(t *testing.T, document any) any {
	t.Helper()

	data, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}

	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}

	return out
}

// nodeKinds holds each node kind of a policy document with each key it uses, as "kind.key", found by where the node
// sits (SPEC.md sections 2 and 14). Operands, groups and literals are told apart by their keys or value together.
type nodeKinds map[string]bool

func (n nodeKinds) object(kind string, value any) map[string]any {
	object, ok := value.(map[string]any)
	if !ok {
		n[kind+".(not an object)"] = true
	}

	for key := range object {
		n[kind+"."+key] = true
	}

	return object
}

func list(value any) []any {
	items, _ := value.([]any)

	return items
}

func members(value any) []any {
	object, _ := value.(map[string]any)

	return slices.Collect(maps.Values(object))
}

func (n nodeKinds) policy(value any) {
	policy := n.object("policy", value)

	for _, fact := range list(policy["facts"]) {
		n.factType(n.object("fact", fact)["type"])
	}

	for _, resource := range members(policy["resources"]) {
		n.resource(resource)
	}
}

func (n nodeKinds) factType(value any) {
	if _, ok := value.(string); ok {
		n["factType.valueType"] = true

		return
	}

	n.object("record", value)
}

func (n nodeKinds) resource(value any) {
	resource := n.object("resource", value)

	for _, fact := range list(resource["facts"]) {
		n.factType(n.object("rowFact", fact)["type"])
	}

	for _, code := range list(resource["code"]) {
		n.object("code", code)
	}

	for _, view := range members(resource["views"]) {
		view := n.object("view", view)
		n.rules(view["allow"], view["deny"], view["boundary"])
	}

	if writes, ok := resource["writes"]; ok {
		n.writes(writes)
	}
}

func (n nodeKinds) rules(lists ...any) {
	for _, rules := range lists {
		for _, rule := range list(rules) {
			n.condition(n.object("rule", rule)["condition"])
		}
	}
}

func (n nodeKinds) condition(value any) {
	for key, value := range n.object("condition", value) {
		switch key {
		case "and", "or":
			for _, part := range list(value) {
				n.condition(part)
			}
		case "not":
			n.condition(value)
		case "visible":
			n.object("visible", value)
		case "isNull":
			n.operand(value)
		case "eq", "ne", "lt", "le", "gt", "ge", "in", "intersects":
			for _, operand := range list(value) {
				n.operand(operand)
			}
		}
	}
}

func (n nodeKinds) operand(value any) {
	operand, _ := value.(map[string]any)
	n["operand."+strings.Join(slices.Sorted(maps.Keys(operand)), "+")] = true

	if context, ok := operand["context"]; ok {
		n["operand.context="+context.(string)] = true //nolint:forcetypeassert // The vectors' contexts are strings
	}

	if literal, ok := operand["literal"]; ok {
		n["literal."+valueKind(literal)] = true
	}
}

// valueKind names a decoded literal's kind: a set by its first element's.
func valueKind(value any) string {
	switch typed := value.(type) {
	case string:
		return "string"
	case bool:
		return "boolean"
	case float64:
		return "integer"
	case []any:
		if len(typed) == 0 {
			return "set<>"
		}

		return "set<" + valueKind(typed[0]) + ">"
	}

	return "other"
}

func (n nodeKinds) writes(value any) {
	writes := n.object("writes", value)

	for _, set := range members(writes["references"]) {
		n.ruleSet(set)
	}

	for _, group := range members(writes["groups"]) {
		n.group(group)
	}

	create := n.object("create", writes["create"])
	n.ruleSet(create["rules"])
	n.object("after", create["after"])
	n.ruleSet(writes["update"])
	n.ruleSet(writes["delete"])

	for _, op := range members(writes["ops"]) {
		n.object("after", n.object("op", op)["after"])
	}

	if upsert, ok := writes["upsert"]; ok {
		n.object("upsert", upsert)
	}
}

func (n nodeKinds) group(value any) {
	group, _ := value.(map[string]any)
	n["group."+strings.Join(slices.Sorted(maps.Keys(group)), "+")] = true
	n.ruleSet(group["rules"])
	n.ruleSet(group["leave"])
	n.ruleSet(group["enter"])

	for _, transition := range list(group["transitions"]) {
		transition := n.object("transition", transition)
		n["transition.from="+valueKind(transition["from"])] = true
		n["transition.to="+valueKind(transition["to"])] = true
		n.ruleSet(transition["rules"])
	}
}

func (n nodeKinds) ruleSet(value any) {
	if value == nil {
		return
	}

	set := n.object("ruleSet", value)
	n.rules(set["allow"], set["deny"])
}

// zeroValueCases are policies with one builder value left at its zero value.
//
//nolint:exhaustruct_v5 // Each case leaves out a field, which is what it checks
func zeroValueCases() (lamassu.PolicyInput, map[string]lamassu.PolicyInput) {
	view := func(rule lamassu.Rule) map[string]lamassu.ViewInput {
		return map[string]lamassu.ViewInput{"main": {Columns: []string{"id"}, Allow: []lamassu.Rule{rule}}}
	}
	resource := func(change func(*lamassu.ResourceInput)) lamassu.PolicyInput {
		input := lamassu.ResourceInput{
			Key:     []string{"id"},
			Columns: map[string]lamassu.ValueType{"id": lamassu.TypeString, "name": lamassu.TypeString},
			Views:   view(lamassu.Rule{Name: "anyone", Condition: lamassu.Constant(true)}),
		}
		change(&input)

		return lamassu.PolicyInput{Subject: lamassu.TypeString, Resources: map[string]lamassu.ResourceInput{"thing": input}}
	}
	writes := func(change func(*lamassu.WritesInput)) lamassu.PolicyInput {
		return resource(func(input *lamassu.ResourceInput) {
			input.Writes = &lamassu.WritesInput{
				Target: "main",
				Groups: map[string]lamassu.Group{"name": lamassu.RuleGroup{Columns: []string{"name"}}},
				Create: lamassu.CreateInput{After: lamassu.KeepsVisible("main")},
				Ops:    map[string]lamassu.OpInput{"rename": {Groups: []string{"name"}, After: lamassu.KeepsVisible("main")}},
			}
			change(input.Writes)
		})
	}

	return writes(func(*lamassu.WritesInput) {}), map[string]lamassu.PolicyInput{
		"no subject": {},
		"no viewer fact type": {
			Subject: lamassu.TypeString,
			Facts:   []lamassu.FactInput{{Name: "tags"}},
		},
		"no row fact type": resource(func(input *lamassu.ResourceInput) {
			input.Facts = []lamassu.RowFactInput{{Name: "tags", Key: []string{"id"}}}
		}),
		"no condition": resource(func(input *lamassu.ResourceInput) {
			input.Views = view(lamassu.Rule{Name: "nothing"})
		}),
		"no operand": resource(func(input *lamassu.ResourceInput) {
			input.Views = view(lamassu.Rule{Name: "nothing", Condition: lamassu.IsNull(lamassu.Operand{})})
		}),
		"no parts": resource(func(input *lamassu.ResourceInput) {
			input.Views = view(lamassu.Rule{Name: "nothing", Condition: lamassu.And()})
		}),
		"no group": writes(func(input *lamassu.WritesInput) {
			input.Groups["name"] = nil
		}),
		"no create after": writes(func(input *lamassu.WritesInput) {
			input.Create.After = nil
		}),
		"no op after": writes(func(input *lamassu.WritesInput) {
			input.Ops["rename"] = lamassu.OpInput{Groups: []string{"name"}}
		}),
	}
}

// TestBuilderFailsClosed checks what a builder value left at its zero value writes: a document DefinePolicy rejects,
// never a default.
func TestBuilderFailsClosed(t *testing.T) {
	t.Parallel()

	valid, cases := zeroValueCases()
	if _, err := lamassu.DefinePolicy(lamassu.BuildPolicy(valid), nil); err != nil {
		t.Fatalf("the base policy: %v", err)
	}

	for name, input := range cases {
		if _, err := lamassu.DefinePolicy(lamassu.BuildPolicy(input), nil); !errors.Is(err, lamassu.ErrShape) {
			t.Errorf("%s: %v, not a shape error", name, err)
		}
	}
}
