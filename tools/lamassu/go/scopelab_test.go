package lamassu_test

import (
	"cmp"
	"encoding/json"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The scope lab: random policies, worlds and principals for scopes, seeded so every run is the same, over a schema with
// set columns, a nullable fact key, correlated record and boolean facts, a relational set compared with columns, an
// opaque fact, a code rule, time columns, and delegations to the same resource (by key, and by a parent column). The
// TypeScript tests' scope lab, ported.

// labTimeLeaves compare times: a column against a value, now, a viewer fact, a row fact's field and another column,
// either way round.
func labTimeLeaves() []string {
	return []string{
		`{"gt": [{"column": "seenAt"}, {"context": "now"}]}`,
		`{"le": [{"column": "seenAt"}, {"literal": 1800000000000}]}`,
		`{"eq": [{"column": "dueAt"}, {"literal": 1}]}`,
		`{"ne": [{"column": "dueAt"}, {"context": "now"}]}`,
		`{"lt": [{"context": "now"}, {"column": "dueAt"}]}`,
		`{"ge": [{"column": "dueAt"}, {"fact": "since"}]}`,
		`{"lt": [{"column": "seenAt"}, {"column": "dueAt"}]}`,
		`{"eq": [{"column": "seenAt"}, {"column": "dueAt"}]}`,
		`{"le": [{"fact": "grant", "field": "until"}, {"column": "seenAt"}]}`,
	}
}

// labLeaves are the conditions random rules are built of.
func labLeaves() []string {
	return append([]string{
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
		`{"ne": [{"fact": "pinned"}, {"fact": "starred"}]}`,
		`{"eq": [{"fact": "starred"}, {"fact": "pinned"}]}`,
		`{"isNull": {"fact": "maxLevel"}}`,
	}, labTimeLeaves()...)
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
		"lamassu": "0.3",
		"subject": "integer",
		"facts": [
			{"name": "kinds", "type": "set<string>"},
			{"name": "maxLevel", "type": "integer?"},
			{"name": "clearance", "type": "boolean"},
			{"name": "profile", "type": {"fields": {"level": "integer?"}, "nullable": true}},
			{"name": "since", "type": "timestamp?"}
		],
		"resources": {"item": {
			"key": ["id"],
			"columns": {
				"id": "integer", "kind": "string?", "tags": "set<string>?", "level": "integer?", "flag": "boolean?",
				"ownerId": "integer?", "parentId": "integer?", "seenAt": "timestamp?", "dueAt": "timestamp?"
			},
			"immutable": [],
			"facts": [
				{"name": "labels", "key": ["id"], "type": "set<string>", "relation": "key"},
				{"name": "grant", "key": ["id"], "type": {"fields": {"until": "timestamp?", "level": "integer?"},
					"nullable": true}, "relation": "keyAndSubject"},
				{"name": "pinned", "key": ["id"], "type": "boolean", "relation": "key"},
				{"name": "byOwner", "key": ["ownerId"], "type": "boolean", "relation": "key"},
				{"name": "starred", "key": ["id"], "type": "boolean", "relation": "keyAndSubject"},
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

// labViewColumns are the columns each of the lab's views shows: a string, a time, an integer and a boolean, each
// nullable, so a page may be ordered by any of them.
func labViewColumns() map[string][]string {
	return map[string][]string{"base": {"id", "kind", "seenAt"}, "full": {"id", "level", "flag", "dueAt"}}
}

// randomLabPolicy is a random policy of the scope lab, with time leaves three times over, and delegations three times
// over in `full`, so a fair share of policies compare times and delegate.
func randomLabPolicy(t *testing.T, random *rand.Rand) (*lamassu.Policy, map[string]any) {
	t.Helper()

	leaves := slices.Concat(labLeaves(), labTimeLeaves(), labTimeLeaves())
	full := slices.Concat(leaves, labDelegations(), labDelegations(), labDelegations())
	document := labDocument(
		labView(random, labViewColumns()["base"], leaves), labView(random, labViewColumns()["full"], full),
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

// labTimes are the scope lab's times, in epoch milliseconds: around the epoch, on either side, and in 2027, where a
// time's milliseconds as seconds (`m / 1000.0`) are no longer exact in floating point.
func labTimes() []int64 {
	return []int64{-2, -1, 0, 1, 2, 3, 4, 1_800_000_000_000, 1_800_000_000_001}
}

// labWorldTimes are the two of the lab's times a world draws its times (and now) from, so its times often meet, and a
// comparison's boundary is tested.
func labWorldTimes(random *rand.Rand) []int64 {
	times := make([]int64, 2)
	for index := range times {
		times[index] = labTimes()[random.IntN(len(labTimes()))]
	}

	return times
}

// labOrder is a random order of a page requiring the views: any of the columns they show, in any order, each either
// way, with nulls first or last. One in four is the key alone, either way: the only order of the lab's whose columns
// are never null, which the translator writes as a row comparison (SPEC.md section 13, "Pages").
func labOrder(random *rand.Rand, views []string) []lamassu.PageOrder {
	if random.IntN(4) == 0 {
		return []lamassu.PageOrder{{
			Column: "id", Direction: []lamassu.Direction{lamassu.Asc, lamassu.Desc}[random.IntN(2)], Nulls: "",
		}}
	}

	columns := []string{}

	for _, view := range views {
		for _, column := range labViewColumns()[view] {
			if !slices.Contains(columns, column) {
				columns = append(columns, column)
			}
		}
	}

	random.Shuffle(len(columns), func(i, j int) { columns[i], columns[j] = columns[j], columns[i] })
	columns = columns[:random.IntN(len(columns)+1)]
	order := make([]lamassu.PageOrder, 0, len(columns))

	for _, column := range columns {
		entry := lamassu.PageOrder{
			Column: column, Direction: []lamassu.Direction{lamassu.Asc, lamassu.Desc}[random.IntN(2)], Nulls: "",
		}
		if column != "id" {
			entry.Nulls = []lamassu.Nulls{lamassu.NullsFirst, lamassu.NullsLast}[random.IntN(2)]
		}

		order = append(order, entry)
	}

	return order
}

// compareInOrder compares two of the lab's rows as a page in the order puts them: by each order column (integers and
// times by value, strings by code unit, false before true, nulls where it says), then by key ascending.
func compareInOrder(order []lamassu.PageOrder, key []string) func(a, b map[string]any) int {
	sorted := slices.Clone(order)

	for _, column := range key {
		if !slices.ContainsFunc(order, func(entry lamassu.PageOrder) bool { return entry.Column == column }) {
			sorted = append(sorted, lamassu.PageOrder{Column: column, Direction: lamassu.Asc, Nulls: ""})
		}
	}

	return func(a, b map[string]any) int {
		for _, entry := range sorted {
			if compared := compareValues(entry, a[entry.Column], b[entry.Column]); compared != 0 {
				return compared
			}
		}

		return 0
	}
}

func compareValues(entry lamassu.PageOrder, left, right any) int {
	switch {
	case left == nil && right == nil:
		return 0
	case left == nil || right == nil:
		if (left == nil) == (entry.Nulls == lamassu.NullsFirst) {
			return -1
		}

		return 1
	}

	compared := 0
	bit := map[bool]int{false: 0, true: 1}

	switch value := left.(type) {
	case int64:
		compared = cmp.Compare(value, right.(int64)) //nolint:forcetypeassert // A column holds one type
	case string:
		compared = strings.Compare(value, right.(string)) //nolint:forcetypeassert // A column holds one type
	case bool:
		compared = cmp.Compare(bit[value], bit[right.(bool)]) //nolint:forcetypeassert // A column holds one type
	}

	if entry.Direction == lamassu.Desc {
		return -compared
	}

	return compared
}

func labTime(random *rand.Rand, times []int64) func() any {
	return func() any { return times[random.IntN(len(times))] }
}

func labIDs() []int64 {
	return []int64{1, 2, 3, 4}
}

func labRow(random *rand.Rand, id int64, times []int64) map[string]any {
	return map[string]any{
		"id":       id,
		"kind":     maybe(random, func() any { return []string{"a", "b", "x"}[random.IntN(3)] }),
		"tags":     maybe(random, func() any { return labStrings(random) }),
		"level":    maybe(random, labInt(random, 0, 2)),
		"flag":     maybe(random, func() any { return random.IntN(2) == 0 }),
		"ownerId":  maybe(random, labInt(random, 1, 2)),
		"parentId": maybe(random, labInt(random, 1, 5)),
		"seenAt":   maybe(random, labTime(random, times)),
		"dueAt":    maybe(random, labTime(random, times)),
	}
}

// labWorld is a random world of the scope lab: its rows, each fact's value per key (each fact with no source one time
// in eight), and whether the rows have a loader. Its times are of the given times.
func labWorld(random *rand.Rand, times []int64) (world, []map[string]any) {
	rows := make([]map[string]any, len(labIDs()))
	for index, id := range labIDs() {
		rows[index] = labRow(random, id, times)
	}

	out := world{Facts: map[string]any{}, Resources: map[string]worldResource{}}
	viewer := map[string]func() any{
		"kinds":     func() any { return labStrings(random) },
		"maxLevel":  func() any { return maybe(random, labInt(random, 0, 2)) },
		"clearance": func() any { return random.IntN(2) == 0 },
		"profile": func() any {
			return maybe(random, func() any { return map[string]any{"level": maybe(random, labInt(random, 0, 2))} })
		},
		"since": func() any { return maybe(random, labTime(random, times)) },
	}

	for _, name := range []string{"kinds", "maxLevel", "clearance", "profile", "since"} {
		if value, ok := sourced(random, viewer[name]); ok {
			out.Facts[name] = value
		}
	}

	item := worldResource{Rows: nil, Facts: labRowFacts(random, times)}
	if random.IntN(2) == 0 {
		item.Rows = rows
	}

	out.Resources["item"] = item

	return out, rows
}

func labRowFacts(random *rand.Rand, times []int64) map[string][]worldFact {
	byID := map[string]func() any{
		"labels": func() any { return labStrings(random) },
		"grant": func() any {
			return maybe(random, func() any {
				return map[string]any{"until": maybe(random, labTime(random, times)), "level": maybe(random, labInt(random, 0, 2))}
			})
		},
		"pinned":  func() any { return random.IntN(2) == 0 },
		"starred": func() any { return random.IntN(2) == 0 },
		"opaque":  func() any { return labStrings(random) },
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

	for _, name := range []string{"labels", "grant", "pinned", "starred", "opaque", "members"} {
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
