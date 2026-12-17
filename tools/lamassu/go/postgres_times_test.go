//nolint:exhaustruct_v5 // Hand-built scopes set only the fields their nodes read
package lamassu_test

import (
	"context"
	"encoding/json"
	mathrand "math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// Time columns bound as `timestamptz`, compared as the floor of their epoch milliseconds (SPEC.md section 13, "Time
// columns").

func TestPostgresTimeBindings(t *testing.T) {
	t.Parallel()

	policy := emptyLabPolicy(t)

	for name, change := range map[string]func(item *lamassu.PostgresResource){
		"a column that isn't a time": func(item *lamassu.PostgresResource) { item.Timestamptz = []string{"level"} },
		"a field that isn't a time":  func(item *lamassu.PostgresResource) { setRelation(item, "grant", "Timestamptz", "level") },
	} {
		bindings := labBindings("lab")
		item := bindings["item"]
		change(&item)
		bindings["item"] = item

		_, err := lamassu.NewPostgresTranslator(policy, bindings)
		expectKind(t, name, err, lamassu.KindUsage)

		if err == nil || !strings.Contains(err.Error(), `Timestamptz names "level", which isn't a timestamp, or is a key column`) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// timeSQLCheck is a filter, and the SQL and values it writes when seenAt and until are bound as times.
type timeSQLCheck struct {
	filter lamassu.Filter
	text   string
	values []any
}

func timeSQLChecks() []timeSQLCheck {
	seen, due := lamassu.Term{Kind: "column", Name: "seenAt"}, lamassu.Term{Kind: "column", Name: "dueAt"}
	until := lamassu.Term{Kind: "field", Name: "until"}
	value := func(value any) lamassu.Term { return lamassu.Term{Kind: "value", Value: value} }
	compare := func(op lamassu.FilterOp, left, right lamassu.Term) lamassu.Filter {
		return lamassu.Filter{Op: op, Terms: []lamassu.Term{left, right}}
	}
	related := func(where lamassu.Filter) lamassu.Filter {
		return lamassu.Filter{Op: "related", Fact: "grant", Where: &where}
	}
	toTimestamp := func(parameter string) string { return "to_timestamp(" + parameter + " / 1000.0)" }
	exists := `EXISTS (SELECT 1 FROM "grants" t_1 WHERE (t_1."item_id" = t."id" AND t_1."user_id" = $1 AND `

	return []timeSQLCheck{
		// A value: its parameter is the bound, or the bound after it, computed before it is sent
		{compare("gt", seen, value(int64(5))), `t."seen_at" >= ` + toTimestamp("$1"), []any{int64(6)}},
		{compare("ge", seen, value(int64(5))), `t."seen_at" >= ` + toTimestamp("$1"), []any{int64(5)}},
		{compare("lt", seen, value(int64(-5))), `t."seen_at" < ` + toTimestamp("$1"), []any{int64(-5)}},
		// Past the safe range, exactly
		{compare("le", seen, value(int64(1<<53-1))), `t."seen_at" < ` + toTimestamp("$1"), []any{int64(1 << 53)}},
		// Flipped when the column is on the right: 5 >= floor(seen) is floor(seen) <= 5
		{compare("ge", value(int64(5)), seen), `t."seen_at" < ` + toTimestamp("$1"), []any{int64(6)}},
		{
			compare("eq", seen, value(int64(5))),
			`(t."seen_at" >= ` + toTimestamp("$1") + ` AND t."seen_at" < ` + toTimestamp("$2") + `)`,
			[]any{int64(5), int64(6)},
		},
		{
			compare("ne", value(int64(5)), seen),
			`(t."seen_at" < ` + toTimestamp("$1") + ` OR t."seen_at" >= ` + toTimestamp("$2") + `)`,
			[]any{int64(5), int64(6)},
		},
		// A null, in a scope built by hand, is sent as it is, so the comparison is null
		{compare("gt", seen, value(nil)), `t."seen_at" >= ` + toTimestamp("$1"), []any{nil}},
		// A column of milliseconds
		{compare("le", seen, due), `t."seen_at" < ` + toTimestamp(`(t."due_ms" + 1)`), []any{}},
		{compare("gt", due, seen), `t."seen_at" < ` + toTimestamp(`t."due_ms"`), []any{}},
		// Another timestamptz column, read as its floor
		{
			related(compare("le", until, seen)),
			exists + `t_1."expires_at" < (date_trunc('milliseconds', t."seen_at", 'UTC') + INTERVAL '1 millisecond')))`,
			[]any{int64(1)},
		},
		{
			related(compare("ge", until, seen)), exists + `t_1."expires_at" >= date_trunc('milliseconds', t."seen_at", 'UTC')))`,
			[]any{int64(1)},
		},
		// Null is null as it is, and a column of milliseconds is compared as it is
		{lamassu.Filter{Op: "isNull", Terms: []lamassu.Term{seen}}, `t."seen_at" IS NULL`, []any{}},
		{compare("lt", due, value(int64(3))), `t."due_ms" < $1`, []any{int64(3)}},
	}
}

func TestPostgresTimeSQL(t *testing.T) {
	t.Parallel()

	grant := lamassu.PostgresRelation{
		Schema: "", Table: "grants", Key: map[string]string{"id": "item_id"}, Subject: "user_id", Element: "",
		Fields: map[string]string{"until": "expires_at"}, Timestamptz: []string{"until"},
	}

	translator, err := lamassu.NewPostgresTranslator(emptyLabPolicy(t), lamassu.PostgresBindings{"item": {
		Schema: "", Table: "items", Columns: map[string]string{"seenAt": "seen_at", "dueAt": "due_ms"},
		Timestamptz: []string{"seenAt"}, Facts: map[string]lamassu.PostgresRelation{"grant": grant},
	}})
	if err != nil {
		t.Fatal(err)
	}

	for _, check := range timeSQLChecks() {
		query, err := translator.Where(labScope(check.filter), lamassu.WhereOptions{Alias: "", FirstParameter: 0, Shape: ""})
		if err != nil {
			t.Fatal(err)
		}

		if query.Text != check.text || string(mustMarshal(query.Values)) != string(mustMarshal(check.values)) {
			t.Errorf("%s: want %s %v, got %s %v", mustMarshal(check.filter), check.text, check.values, query.Text,
				query.Values)
		}
	}
}

// timedPolicy has days keyed by a time, and events on a day, delegated to by the time and matched to a holiday fact
// keyed by it.
const timedPolicy = `{
	"lamassu": "0.2", "subject": "integer", "facts": [],
	"resources": {
		"day": {
			"key": ["at"], "columns": {"at": "timestamp"}, "immutable": [], "facts": [], "code": [],
			"views": {"open": {
				"columns": ["at"], "deny": [], "boundary": [], "allow": [{"name": "any", "condition": {"const": true}}]
			}}
		},
		"event": {
			"key": ["id"], "columns": {"id": "integer", "at": "timestamp?"}, "immutable": [], "code": [],
			"facts": [{"name": "holiday", "key": ["at"], "type": "boolean", "relation": "key"}],
			"views": {"open": {
				"columns": ["id"], "deny": [], "boundary": [],
				"allow": [
					{"name": "onAnOpenDay", "condition": {"visible": {"view": "day.open", "via": ["at"]}}},
					{"name": "onAHoliday", "condition": {"eq": [{"fact": "holiday"}, {"literal": true}]}}
				]
			}}
		}
	}
}`

func TestPostgresTimeKeys(t *testing.T) {
	t.Parallel()

	policy, err := lamassu.ParsePolicy([]byte(timedPolicy), nil)
	if err != nil {
		t.Fatal(err)
	}

	translator, err := lamassu.NewPostgresTranslator(policy, lamassu.PostgresBindings{
		"day": {Schema: "", Table: "days", Columns: map[string]string{"at": "at_ms"}, Timestamptz: nil, Facts: nil},
		"event": {
			Schema: "", Table: "events", Columns: nil, Timestamptz: []string{"at"},
			Facts: map[string]lamassu.PostgresRelation{"holiday": {
				Schema: "", Table: "holidays", Key: map[string]string{"at": "at_ms"}, Subject: "", Element: "", Fields: nil,
				Timestamptz: nil,
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	always := lamassu.Filter{Op: "const", Value: true}
	floor := `floor(extract(epoch FROM t."at") * 1000)`

	for branch, want := range map[*lamassu.Filter]string{
		{Op: "visible", View: "day.open", Via: []string{"at"}, Where: &always}: floor + ` IN (SELECT t_1."at_ms" FROM "days" t_1 WHERE TRUE)`,
		{Op: "related", Fact: "holiday", Where: &always}:                       floor + ` IN (SELECT t_1."at_ms" FROM "holidays" t_1 WHERE TRUE)`,
	} {
		query, err := translator.Where(lamassu.Scope{
			Resource: "event", Views: []string{"open"}, Subject: int64(1), Widened: []lamassu.Widened{}, Exact: true,
			Branches: []lamassu.Filter{*branch}, Filter: always,
		}, lamassu.WhereOptions{Alias: "", FirstParameter: 0, Shape: ""})
		if err != nil || query.Text != want {
			t.Errorf("want %s, got %s (%v)", want, query.Text, err)
		}
	}

	_, err = lamassu.NewPostgresTranslator(policy, lamassu.PostgresBindings{
		"day": {Schema: "", Table: "days", Columns: nil, Timestamptz: []string{"at"}, Facts: nil},
	})
	if err == nil || !strings.Contains(err.Error(), `bindings.day.Timestamptz names "at", which isn't a timestamp, or is a key column`) {
		t.Errorf("a key column bound as a time: %v", err)
	}
}

// timeOperands are every kind of operand a time comparison has: a column, now, a literal, a viewer fact and a row
// fact's field.
func timeOperands() []string {
	return []string{
		`{"column": "seenAt"}`, `{"column": "dueAt"}`, `{"context": "now"}`, `{"literal": 1}`, `{"fact": "since"}`,
		`{"fact": "grant", "field": "until"}`,
	}
}

// timeComparisonRun is a random scope lab policy allowing what one comparison of times (or its negation) holds for, a
// world of four items, and the gate deciding them.
func timeComparisonRun(t *testing.T, random *mathrand.Rand) (*lamassu.Policy, world, []map[string]any, *lamassu.Gate) {
	t.Helper()

	times := []int64{-1, 0, 1, 1_800_000_000_000}
	maybeTime := func() any { return maybe(random, func() any { return times[random.IntN(len(times))] }) }
	operands := timeOperands()
	condition := json.RawMessage(`{"` + []string{"eq", "ne", "lt", "le", "gt", "ge"}[random.IntN(6)] + `": [` +
		operands[random.IntN(len(operands))] + ", " + operands[random.IntN(len(operands))] + "]}")

	if random.IntN(2) == 0 {
		condition = mustMarshal(map[string]any{"not": condition})
	}

	empty := map[string]any{"columns": []string{"id"}, "allow": []any{}, "deny": []any{}, "boundary": []any{}}
	document := labDocument(map[string]any{
		"columns": []string{"id"}, "deny": []any{}, "boundary": []any{},
		"allow": []any{map[string]any{"name": "compared", "condition": condition}},
	}, empty)

	policy, err := lamassu.ParsePolicy(mustMarshal(document), labRuleCode())
	if err != nil {
		t.Fatal(err)
	}

	rows, grants := make([]map[string]any, 0, len(labIDs())), make([]worldFact, 0, len(labIDs()))

	for _, key := range labIDs() {
		rows = append(rows, map[string]any{
			"id": key, "kind": nil, "tags": nil, "level": nil, "flag": nil, "ownerId": nil, "parentId": nil,
			"seenAt": maybeTime(), "dueAt": maybeTime(),
		})
		grants = append(grants, worldFact{
			Key: map[string]any{"id": key}, Value: map[string]any{"until": maybeTime(), "level": nil},
		})
	}

	data := world{
		Facts:     map[string]any{"since": maybeTime()},
		Resources: map[string]worldResource{"item": {Rows: rows, Facts: map[string][]worldFact{"grant": grants}}},
	}

	var parsed map[string]any

	_ = json.Unmarshal(mustMarshal(document), &parsed)
	harness := &harness{log: nil, audit: nil}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: int64(1)}, Now: time.UnixMilli(times[random.IntN(len(times))]),
		Sources: harness.sources(parsed, data), Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	return policy, data, rows, gate
}

// TestPostgresTimeComparisons checks one comparison of times at a time, with each time bound either way and stored
// some microseconds past its millisecond, selects exactly the rows the gate allows.
func TestPostgresTimeComparisons(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	database := newLabDB(t)
	random := mathrand.New(mathrand.NewPCG(20261217, 13)) //nolint:gosec // Seeded, so every run draws the same

	for range 400 {
		policy, data, rows, gate := timeComparisonRun(t, random)

		scope, err := gate.Scope(ctx, "item", []string{"base"})
		if err != nil || !scope.Exact {
			t.Fatalf("an exact scope: %v, %v", scope, err)
		}

		filtered, err := gate.Filter(ctx, "item", rows, lamassu.Views{Required: []string{"base"}, Optional: nil})
		if err != nil {
			t.Fatal(err)
		}

		translator, err := lamassu.NewPostgresTranslator(policy,
			labBindingsWith(database.schema, randomTimeColumns(random)))
		if err != nil {
			t.Fatal(err)
		}

		where, err := translator.Where(scope, lamassu.WhereOptions{Alias: "", FirstParameter: 0, Shape: ""})
		if err != nil {
			t.Fatal(err)
		}

		database.inTransaction(ctx, worldInserts(data, rows, int64(1), labMicros(random)),
			func(ctx context.Context, transaction pgx.Tx) {
				found := idsOf(database.query(ctx, transaction, "SELECT t.item_id AS id FROM "+database.table("Item")+
					" t WHERE "+where.Text+" ORDER BY t.item_id", where.Values))
				if allowed := idsOf(filtered.Visible); !slices.Equal(found, allowed) {
					t.Fatalf("the scope %s selects %v, and the gate allows %v\n%s", mustMarshal(scope), found, allowed,
						where.Text)
				}
			})
	}
}

// TestPostgresTimeFloor checks Postgres's floor of a `timestamptz`'s epoch milliseconds, as the translator matches a
// time column with a key column of milliseconds, is the gate's: the floor, before 1970 too.
func TestPostgresTimeFloor(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	database := newLabDB(t)
	texts := []string{
		"1969-12-31T23:59:59.998999Z", "1969-12-31T23:59:59.999001Z", "1970-01-01T00:00:00.000999Z",
		"2027-01-15T08:00:00.000500Z", "1900-06-01T12:00:00.123999Z",
	}
	want := []int64{-2, -1, 0, 1_800_000_000_000, -2_195_899_199_877}

	database.inTransaction(ctx, nil, func(ctx context.Context, transaction pgx.Tx) {
		rows := database.query(ctx, transaction, "SELECT at, floor(extract(epoch FROM at) * 1000)::bigint AS floor "+
			"FROM unnest($1::timestamptz[]) WITH ORDINALITY AS times (at, n) ORDER BY n", []any{texts})

		for index, row := range rows {
			at, _ := row["at"].(time.Time)
			if at.UnixMilli() != want[index] || row["floor"] != want[index] {
				t.Errorf("%s: want %d, got %d and %v", texts[index], want[index], at.UnixMilli(), row["floor"])
			}
		}
	})
}
