package lamassu_test

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// What the gate makes of the Go values pgx reads each column type as, which no test vector can hold: a value is read as
// what the database holds, or refused, and never read as another.

// The ways the gate can read a value: as null, as the value the case expects, or not at all, which is a row error.
const (
	readsNull    = "null"
	readsValue   = "value"
	readsNeither = "neither null nor the value"
	refuses      = "refused"
)

// pgxCase is an SQL expression read for a column of a type of the policy, whose value is want: rowToMap says how the
// gate reads what [pgx.RowToMap] gives, and scanned what scanning into target gives.
type pgxCase struct {
	sql, typ string
	want     lamassu.Operand
	rowToMap string
	target   any
	scanned  string
}

func pgxCases() []pgxCase {
	const far = "timestamptz '9999-12-31 00:00:00Z'"

	return []pgxCase{
		{"7::int2", "integer", lamassu.Literal(7), readsValue, new(int16), readsValue},
		{"7::int4", "integer", lamassu.Literal(7), readsValue, new(int32), readsValue},
		{"7::int8", "integer", lamassu.Literal(7), readsValue, new(int64), readsValue},
		{"7::int8", "integer", lamassu.Literal(7), readsValue, new(int), readsValue},
		{"7::float8", "integer", lamassu.Literal(7), readsValue, new(float64), readsValue},
		{"7.5::float8", "integer", lamassu.Literal(7), refuses, new(float64), refuses},
		// A pgtype.Numeric
		{"7::numeric", "integer", lamassu.Literal(7), refuses, new(int64), readsValue},
		{"9007199254740993::int8", "integer", lamassu.Literal(7), refuses, new(int64), refuses},
		{"null::int8", "integer?", lamassu.Literal(7), readsNull, new(any), readsNull},
		{"null::int8", "integer", lamassu.Literal(7), refuses, new(any), refuses},
		// A pointer isn't read, nil or not
		{"null::int8", "integer?", lamassu.Literal(7), readsNull, new(*int64), refuses},
		{"7::int8", "integer?", lamassu.Literal(7), readsValue, new(*int64), refuses},

		{"'a'::text", "string", lamassu.Literal("a"), readsValue, new(string), readsValue},
		{"'a'::varchar(3)", "string", lamassu.Literal("a"), readsValue, new(OwnerID), readsValue},
		// bpchar pads
		{"'a'::char(3)", "string", lamassu.Literal("a"), readsNeither, new(string), readsNeither},
		{"null::text", "string?", lamassu.Literal("a"), readsNull, new(any), readsNull},
		// A [16]byte
		{
			"'00000000-0000-0000-0000-000000000007'::uuid", "string", lamassu.Literal("00000000-0000-0000-0000-000000000007"), refuses,
			new(string), readsValue,
		},
		{"'a'::bytea", "string", lamassu.Literal("a"), refuses, new([]byte), refuses},

		{"true", "boolean", lamassu.Literal(true), readsValue, new(bool), readsValue},
		{"null::boolean", "boolean?", lamassu.Literal(true), readsNull, new(any), readsNull},

		{"timestamptz '1970-01-01 00:00:00.0019Z'", "timestamp", lamassu.Literal(1), readsValue, new(time.Time), readsValue},
		{"timestamptz '1969-12-31 23:59:59.9999Z'", "timestamp", lamassu.Literal(-1), readsValue, new(time.Time), readsValue},
		{"timestamp '1970-01-01 00:00:00.001'", "timestamp", lamassu.Literal(1), readsValue, new(time.Time), readsValue},
		{"date '1970-01-02'", "timestamp", lamassu.Literal(86_400_000), readsValue, new(time.Time), readsValue},
		{"1::int8", "timestamp", lamassu.Literal(1), readsValue, new(int64), readsValue},
		{far, "timestamp", lamassu.Literal(253_402_214_400_000), readsValue, new(time.Time), readsValue},
		{"null::timestamptz", "timestamp?", lamassu.Literal(1), readsNull, new(any), readsNull},
		// A pgtype.InfinityModifier, an int8 of 1 or -1. Scanning one into a time.Time fails, in pgx
		{"timestamptz 'infinity'", "timestamp", lamassu.Literal(1), refuses, new(any), refuses},
		{"timestamptz '-infinity'", "timestamp", lamassu.Literal(-1), refuses, new(any), refuses},
		{"date 'infinity'", "timestamp?", lamassu.Literal(1), refuses, new(any), refuses},
		// A pgtype.Interval, and a time.Duration
		{"interval '1 millisecond'", "timestamp", lamassu.Literal(1_000_000), refuses, new(time.Duration), refuses},

		{"'{a}'::text[]", "set<string>", lamassu.Literal("a"), readsValue, new([]string), readsValue},
		{"'{a}'::varchar[]", "set<string>?", lamassu.Literal("a"), readsValue, new([]OwnerID), readsValue},
		{"'{}'::text[]", "set<string>?", lamassu.Literal("a"), readsNeither, new([]string), readsNeither},
		// NULL scanned into a slice is a nil slice, which is null where the column may be null, and empty elsewhere
		{"null::text[]", "set<string>?", lamassu.Literal("a"), readsNull, new([]string), readsNull},
		{"null::text[]", "set<string>", lamassu.Literal("a"), refuses, new([]string), readsNeither},
		{"'{a,null}'::text[]", "set<string>", lamassu.Literal("a"), refuses, new([]*string), refuses},
		{"'{7}'::int8[]", "set<integer>", lamassu.Literal(7), readsValue, new([]int64), readsValue},
		{"'{7}'::int4[]", "set<integer>?", lamassu.Literal(7), readsValue, new([]int32), readsValue},
		{"null::int8[]", "set<integer>?", lamassu.Literal(7), readsNull, new([]int64), readsNull},
	}
}

func TestPgxValues(t *testing.T) {
	t.Parallel()

	conn, err := pgx.Connect(t.Context(), os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { _ = conn.Close(t.Context()) })

	for _, test := range pgxCases() {
		found, err := conn.Query(t.Context(), "SELECT 'r1' AS id, "+test.sql+" AS value")
		if err != nil {
			t.Fatalf("%s: %v", test.sql, err)
		}

		row, err := pgx.CollectExactlyOneRow(found, pgx.RowToMap)
		if err != nil {
			t.Fatalf("%s: %v", test.sql, err)
		}

		if got := readAs(t, test, row["value"]); got != test.rowToMap {
			t.Errorf("%s as %s, by RowToMap a %T: %s, not %s", test.sql, test.typ, row["value"], got, test.rowToMap)
		}

		if err := conn.QueryRow(t.Context(), "SELECT "+test.sql).Scan(test.target); err != nil {
			t.Fatalf("%s: %v", test.sql, err)
		}

		scanned := reflect.ValueOf(test.target).Elem().Interface()
		if got := readAs(t, test, scanned); got != test.scanned {
			t.Errorf("%s as %s, scanned as a %T: %s, not %s", test.sql, test.typ, scanned, got, test.scanned)
		}
	}
}

// readAs is how the gate reads a value for a column of the case's type.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func readAs(t *testing.T, test pgxCase, value any) string {
	t.Helper()

	same := lamassu.Eq(lamassu.Col("value"), test.want)
	if strings.HasPrefix(test.typ, "set<") {
		same = lamassu.In(test.want, lamassu.Col("value"))
	}

	view := func(condition lamassu.Condition) lamassu.ViewInput {
		return lamassu.ViewInput{Columns: []string{"id"}, Allow: []lamassu.Rule{{Name: "is", Condition: condition}}}
	}
	views := map[string]lamassu.ViewInput{readsValue: view(same)}

	if strings.HasSuffix(test.typ, "?") {
		views[readsNull] = view(lamassu.IsNull(lamassu.Col("value")))
	}

	policy := mustDefine(t, lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: lamassu.TypeString,
		Resources: map[string]lamassu.ResourceInput{"thing": {
			Key:     []string{"id"},
			Columns: map[string]lamassu.ValueType{"id": "string", "value": lamassu.ValueType(test.typ)},
			Views:   views,
		}},
	}))

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: notesNow(), Sources: lamassu.Sources{Facts: nil, Resources: nil},
		Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	for name := range views {
		result, err := gate.Filter(t.Context(), "thing", []map[string]any{{"id": "r1", "value": value}}, lamassu.Views{
			Required: []string{name}, Optional: nil,
		})
		if err != nil {
			expectKind(t, test.sql, err, lamassu.KindRow)

			return refuses
		}

		if len(result.Visible) == 1 {
			return name
		}
	}

	return readsNeither
}

// TestRefusedValuesSayTheirType hands in values whose JSON looks valid: the message says the Go type that isn't.
func TestRefusedValuesSayTheirType(t *testing.T) {
	t.Parallel()

	text := "a"

	for _, test := range []struct {
		typ   string
		value any
		want  string
	}{
		{"string", &text, `must be string, got "a" (a *string)`},
		{"timestamp", time.Millisecond, "must be timestamp, got 1000000 (a time.Duration)"},
		{"timestamp", time.Unix(1<<61, 0), "must be timestamp, got a time.Time"},
		{"string", make(chan int), "must be string, got a chan int"},
		{"integer", json.Number("1.5"), "must be integer, got 1.5 (a json.Number)"},
		{"integer", "1", `must be integer, got "1"`},
	} {
		policy := mustDefine(t, lamassu.BuildPolicy(lamassu.PolicyInput{
			Subject: lamassu.TypeString, Facts: nil,
			Resources: map[string]lamassu.ResourceInput{"thing": {
				Key: []string{"id"}, Columns: map[string]lamassu.ValueType{"id": lamassu.ValueType(test.typ)},
				Immutable: nil, Facts: nil, Code: nil, Writes: nil,
				Views: map[string]lamassu.ViewInput{"card": {
					Columns: []string{"id"}, Allow: nil, Deny: nil, Boundary: nil,
				}},
			}},
		}))

		gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: "ada"}, Now: notesNow(), Sources: lamassu.Sources{Facts: nil, Resources: nil},
			Audit: noAudit,
		})
		if err != nil {
			t.Fatal(err)
		}

		_, err = gate.Filter(t.Context(), "thing", []map[string]any{{"id": test.value}}, lamassu.Views{
			Required: []string{"card"}, Optional: nil,
		})
		if err == nil || !strings.HasSuffix(err.Error(), test.want) {
			t.Errorf("%s: %v, not %s", fmt.Sprintf("%T", test.value), err, test.want)
		}
	}
}
