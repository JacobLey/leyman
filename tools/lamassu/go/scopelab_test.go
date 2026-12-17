package lamassu_test

import (
	"encoding/json"
	"math/rand/v2"
	"slices"
	"strconv"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The scope lab: random policies, worlds and principals for scopes, seeded so every run is the same, over a schema with
// set columns, a nullable fact key, correlated record and boolean facts, a relational set compared with columns, an
// opaque fact, a code rule, and delegations to the same resource (by key, and by a parent column). The TypeScript
// tests' scope lab, ported.

// labLeaves are the conditions random rules are built of.
func labLeaves() []string {
	return []string{
		`{"in": [{"column": "kind"}, {"fact": "kinds"}]}`,
		`{"in": [{"literal": "a"}, {"column": "tags"}]}`,
		`{"in": [{"column": "kind"}, {"column": "tags"}]}`,
		`{"intersects": [{"column": "tags"}, {"fact": "kinds"}]}`,
		`{"intersects": [{"fact": "labels"}, {"column": "tags"}]}`,
		`{"in": [{"column": "kind"}, {"fact": "labels"}]}`,
		`{"intersects": [{"fact": "labels"}, {"fact": "kinds"}]}`,
		`{"intersects": [{"fact": "labels"}, {"fact": "labels"}]}`,
		`{"eq": [{"fact": "grant", "field": "level"}, {"fact": "grant", "field": "level"}]}`,
		`{"in": [{"literal": "x"}, {"fact": "labels"}]}`,
		`{"intersects": [{"literal": []}, {"fact": "labels"}]}`,
		`{"isNull": {"fact": "grant"}}`,
		`{"gt": [{"fact": "grant", "field": "until"}, {"context": "now"}]}`,
		`{"isNull": {"fact": "grant", "field": "until"}}`,
		`{"eq": [{"fact": "grant", "field": "level"}, {"column": "level"}]}`,
		`{"le": [{"column": "level"}, {"fact": "maxLevel"}]}`,
		`{"eq": [{"fact": "pinned"}, {"literal": true}]}`,
		`{"eq": [{"fact": "pinned"}, {"column": "flag"}]}`,
		`{"eq": [{"fact": "byOwner"}, {"literal": true}]}`,
		`{"in": [{"literal": "x"}, {"fact": "opaque"}]}`,
		`{"intersects": [{"fact": "labels"}, {"fact": "opaque"}]}`,
		`{"eq": [{"column": "ownerId"}, {"context": "subject"}]}`,
		`{"isNull": {"column": "level"}}`,
		`{"eq": [{"fact": "clearance"}, {"literal": true}]}`,
		`{"ne": [{"column": "kind"}, {"literal": "b"}]}`,
		`{"code": "even"}`,
		`{"code": "cleared"}`,
		`{"ge": [{"column": "level"}, {"fact": "profile", "field": "level"}]}`,
		`{"in": [{"literal": "a"}, {"fact": "notes"}]}`,
		`{"intersects": [{"fact": "notes"}, {"fact": "kinds"}]}`,
		`{"in": [{"column": "level"}, {"literal": [10, 2, 1]}]}`,
		`{"in": [{"context": "subject"}, {"fact": "members"}]}`,
		`{"eq": [{"fact": "pinned"}, {"fact": "byOwner"}]}`,
		`{"isNull": {"fact": "maxLevel"}}`,
	}
}

func labDelegations() []string {
	return []string{
		`{"visible": {"view": "item.base", "via": ["id"]}}`,
		`{"visible": {"view": "item.base", "via": ["parentId"]}}`,
	}
}

// labCondition is a random condition of the pool's leaves: a leaf four times in seven, else a `not`, `and` or `or`,
// and always a leaf below three levels.
func labCondition(random *rand.Rand, pool []string, depth int) json.RawMessage {
	choice := random.IntN(7)
	if depth >= 3 || choice < 4 {
		return json.RawMessage(pool[random.IntN(len(pool))])
	}

	if choice == 4 {
		return mustMarshal(map[string]any{"not": labCondition(random, pool, depth+1)})
	}

	parts := make([]json.RawMessage, 1+random.IntN(3))
	for index := range parts {
		parts[index] = labCondition(random, pool, depth+1)
	}

	return mustMarshal(map[string]any{map[bool]string{true: "and", false: "or"}[choice == 5]: parts})
}

func labRules(random *rand.Rand, prefix string, pool []string, most int) []any {
	rules := make([]any, random.IntN(most+1))
	for index := range rules {
		rules[index] = map[string]any{"name": prefix + strconv.Itoa(index), "condition": labCondition(random, pool, 0)}
	}

	return rules
}

func labView(random *rand.Rand, columns []string, pool []string) map[string]any {
	return map[string]any{
		"columns":  columns,
		"allow":    labRules(random, "allow", pool, 3),
		"deny":     labRules(random, "deny", pool, 2),
		"boundary": labRules(random, "boundary", pool, 2),
	}
}

// labDocument is the scope lab's policy, with its two views.
func labDocument(base, full map[string]any) map[string]any {
	var document map[string]any

	_ = json.Unmarshal([]byte(`{
		"lamassu": "0.2",
		"subject": "integer",
		"facts": [
			{"name": "kinds", "type": "set<string>"},
			{"name": "maxLevel", "type": "integer?"},
			{"name": "clearance", "type": "boolean"},
			{"name": "profile", "type": {"fields": {"level": "integer?"}, "nullable": true}}
		],
		"resources": {"item": {
			"key": ["id"],
			"columns": {
				"id": "integer", "kind": "string?", "tags": "set<string>?", "level": "integer?", "flag": "boolean?",
				"ownerId": "integer?", "parentId": "integer?"
			},
			"immutable": [],
			"facts": [
				{"name": "labels", "key": ["id"], "type": "set<string>", "relation": "key"},
				{"name": "grant", "key": ["id"], "type": {"fields": {"until": "timestamp?", "level": "integer?"},
					"nullable": true}, "relation": "keyAndSubject"},
				{"name": "pinned", "key": ["id"], "type": "boolean", "relation": "key"},
				{"name": "byOwner", "key": ["ownerId"], "type": "boolean", "relation": "key"},
				{"name": "opaque", "key": ["id"], "type": "set<string>"},
				{"name": "members", "key": ["id"], "type": "set<integer>", "relation": "key"},
				{"name": "notes", "key": ["ownerId"], "type": "set<string>", "relation": "keyAndSubject"}
			],
			"code": [
				{"name": "even", "columns": ["id"], "facts": []},
				{"name": "cleared", "columns": [], "facts": ["clearance", "pinned"]}
			]
		}}
	}`), &document)

	resources, _ := document["resources"].(map[string]any)
	item, _ := resources["item"].(map[string]any)
	item["views"] = map[string]any{"base": base, "full": full}

	return document
}

// randomLabPolicy is a random policy of the scope lab, with delegations three times over in `full`, so a fair share of
// policies delegate.
func randomLabPolicy(t *testing.T, random *rand.Rand) (*lamassu.Policy, map[string]any) {
	t.Helper()

	full := slices.Concat(labLeaves(), labDelegations(), labDelegations(), labDelegations())
	document := labDocument(
		labView(random, []string{"id", "kind"}, labLeaves()), labView(random, []string{"id", "level"}, full),
	)

	policy, err := lamassu.ParsePolicy(mustMarshal(document), labRuleCode())
	if err != nil {
		t.Fatal(err)
	}

	var parsed map[string]any

	_ = json.Unmarshal(mustMarshal(document), &parsed)

	return policy, parsed
}

// labRuleCode is the lab's code rules: `even` for an even id, `cleared` when the clearance fact is true.
func labRuleCode() lamassu.CodeRules {
	return lamassu.CodeRules{"item": {
		"even": func(row, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
			id, _ := row["id"].(int64)

			return id%2 == 0, nil
		},
		"cleared": func(_, facts map[string]any, _ lamassu.RuleContext) (bool, error) {
			return facts["clearance"] == true, nil
		},
	}}
}

// maybe is nil one time in four, else the value.
func maybe(random *rand.Rand, value func() any) any {
	if random.IntN(4) == 0 {
		return nil
	}

	return value()
}

// sourced is the value, or absent (no source) one time in eight.
func sourced(random *rand.Rand, value func() any) (any, bool) {
	if random.IntN(8) == 0 {
		return nil, false
	}

	return value(), true
}

// labStrings is a subset of a, b and x in any order: a set's order is not its value, and a scope writes it sorted.
func labStrings(random *rand.Rand) []string {
	out := []string{}

	for _, item := range []string{"a", "b", "x"} {
		if random.IntN(2) == 0 {
			out = append(out, item)
		}
	}

	random.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })

	return out
}

func labInt(random *rand.Rand, low, high int) func() any {
	return func() any { return int64(low + random.IntN(high-low+1)) }
}

func labIDs() []int64 {
	return []int64{1, 2, 3, 4}
}

func labRow(random *rand.Rand, id int64) map[string]any {
	return map[string]any{
		"id":       id,
		"kind":     maybe(random, func() any { return []string{"a", "b", "x"}[random.IntN(3)] }),
		"tags":     maybe(random, func() any { return labStrings(random) }),
		"level":    maybe(random, labInt(random, 0, 2)),
		"flag":     maybe(random, func() any { return random.IntN(2) == 0 }),
		"ownerId":  maybe(random, labInt(random, 1, 2)),
		"parentId": maybe(random, labInt(random, 1, 5)),
	}
}

// labWorld is a random world of the scope lab: its rows, each fact's value per key (each fact with no source one time
// in eight), and whether the rows have a loader.
func labWorld(random *rand.Rand) (world, []map[string]any) {
	rows := make([]map[string]any, len(labIDs()))
	for index, id := range labIDs() {
		rows[index] = labRow(random, id)
	}

	out := world{Facts: map[string]any{}, Resources: map[string]worldResource{}}
	viewer := map[string]func() any{
		"kinds":     func() any { return labStrings(random) },
		"maxLevel":  func() any { return maybe(random, labInt(random, 0, 2)) },
		"clearance": func() any { return random.IntN(2) == 0 },
		"profile": func() any {
			return maybe(random, func() any { return map[string]any{"level": maybe(random, labInt(random, 0, 2))} })
		},
	}

	for _, name := range []string{"kinds", "maxLevel", "clearance", "profile"} {
		if value, ok := sourced(random, viewer[name]); ok {
			out.Facts[name] = value
		}
	}

	item := worldResource{Rows: nil, Facts: labRowFacts(random)}
	if random.IntN(2) == 0 {
		item.Rows = rows
	}

	out.Resources["item"] = item

	return out, rows
}

func labRowFacts(random *rand.Rand) map[string][]worldFact {
	byID := map[string]func() any{
		"labels": func() any { return labStrings(random) },
		"grant": func() any {
			return maybe(random, func() any {
				return map[string]any{"until": maybe(random, labInt(random, 0, 4)), "level": maybe(random, labInt(random, 0, 2))}
			})
		},
		"pinned": func() any { return random.IntN(2) == 0 },
		"opaque": func() any { return labStrings(random) },
		"members": func() any {
			members := []int64{}

			for _, member := range []int64{1, 2, 3} {
				if random.IntN(2) == 0 {
					members = append(members, member)
				}
			}

			return members
		},
	}
	byOwner := map[string]func() any{
		"byOwner": func() any { return random.IntN(2) == 0 },
		"notes":   func() any { return labStrings(random) },
	}
	facts := map[string][]worldFact{}

	for _, name := range []string{"labels", "grant", "pinned", "opaque", "members"} {
		if _, ok := sourced(random, func() any { return nil }); ok {
			for _, id := range labIDs() {
				facts[name] = append(facts[name], worldFact{Key: map[string]any{"id": id}, Value: byID[name]()})
			}
		}
	}

	for _, name := range []string{"byOwner", "notes"} {
		if _, ok := sourced(random, func() any { return nil }); ok {
			for _, owner := range []int64{1, 2} {
				facts[name] = append(facts[name], worldFact{Key: map[string]any{"ownerId": owner}, Value: byOwner[name]()})
			}
		}
	}

	return facts
}

// labPrincipal is a random principal of the scope lab, its scope any subset of the views, and its subject (nil for an
// unbounded service).
//
//nolint:ireturn // Whichever principal the run draws
func labPrincipal(random *rand.Rand) (lamassu.Principal, any) {
	subject := int64(1 + random.IntN(2))
	scope := []string{}

	for _, view := range []string{"item.base", "item.full"} {
		if random.IntN(2) == 0 {
			scope = append(scope, view)
		}
	}

	switch random.IntN(4) {
	case 0:
		return lamassu.User{ID: subject}, subject
	case 1:
		return lamassu.Delegated{User: subject, Agent: "agent", Scope: scope}, subject
	case 2:
		return lamassu.Service{Name: "mailer", About: subject, Scope: scope}, subject
	default:
		return lamassu.UnboundedService{Name: "indexer", Reason: "reindex", Scope: scope}, nil
	}
}
