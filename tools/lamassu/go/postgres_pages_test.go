//nolint:exhaustruct_v5 // Hand-built scopes set only the fields their nodes read
package lamassu_test

import (
	"strings"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// Ordered pages: the order's columns, then the key, with nulls placed as asked, and a time column read as its
// millisecond (SPEC.md section 13, "Pages").

// orderedLabTranslator translates the scope lab with `full` showing level, seenAt and kind, and seenAt bound as a time.
func orderedLabTranslator(t *testing.T) *lamassu.PostgresTranslator {
	t.Helper()

	empty := map[string]any{"columns": []string{"id"}, "allow": []any{}, "deny": []any{}, "boundary": []any{}}
	full := map[string]any{
		"columns": []string{"id", "level", "seenAt", "kind"}, "allow": []any{}, "deny": []any{}, "boundary": []any{},
	}

	policy, err := lamassu.ParsePolicy(mustMarshal(labDocument(empty, full)), labRuleCode())
	if err != nil {
		t.Fatal(err)
	}

	translator, err := lamassu.NewPostgresTranslator(policy, lamassu.PostgresBindings{"item": {
		Schema: "", Table: "items", Columns: map[string]string{"seenAt": "seen_at"}, Timestamptz: []string{"seenAt"},
	}})
	if err != nil {
		t.Fatal(err)
	}

	return translator
}

// orderedPageCheck is a page's options, and the SQL and values it writes.
type orderedPageCheck struct {
	name    string
	options lamassu.PageQueryOptions
	text    string
	values  []any
}

func orderedPageChecks() []orderedPageCheck {
	const (
		columns = `SELECT t."dueAt" AS "dueAt", t."flag" AS "flag", t."id" AS "id", t."kind" AS "kind", ` +
			`t."level" AS "level", t."ownerId" AS "ownerId", t."parentId" AS "parentId", t."seen_at" AS "seenAt", ` +
			`t."tags" AS "tags" FROM "items" t WHERE `
		seen    = `date_trunc('milliseconds', t."seen_at", 'UTC')`
		orderBy = ` ORDER BY t."level" DESC NULLS LAST, ` + seen + ` ASC NULLS FIRST, t."id" ASC`
	)

	order := []lamassu.PageOrder{
		{Column: "level", Direction: lamassu.Desc, Nulls: lamassu.NullsLast},
		{Column: "seenAt", Direction: lamassu.Asc, Nulls: lamassu.NullsFirst},
	}

	return []orderedPageCheck{
		{"the first page", lamassu.PageQueryOptions{Limit: 5, After: nil, Order: order}, columns + "TRUE" + orderBy + " LIMIT $1", []any{5}},
		{
			// After a null with nulls first, any time is after it; after a value, nulls last come after it
			"after a null and a value",
			lamassu.PageQueryOptions{Limit: 5, Order: order, After: map[string]any{
				"id": int64(3), "level": int64(2), "seenAt": nil, "kind": "ignored",
			}},
			columns + `((t."level" < $1 OR t."level" IS NULL) OR (t."level" = $2 AND (` + seen + ` IS NOT NULL OR (` +
				seen + ` IS NULL AND t."id" > $3))))` + orderBy + " LIMIT $4",
			[]any{2, 2, 3, 5},
		},
		{
			// After a null with nulls last, only more nulls; a time is compared as its millisecond
			"after a null with nulls last",
			lamassu.PageQueryOptions{Limit: 5, After: map[string]any{"id": int64(3), "level": nil, "seenAt": int64(7)}, Order: []lamassu.PageOrder{
				{Column: "level", Direction: lamassu.Asc, Nulls: lamassu.NullsLast},
				{Column: "seenAt", Direction: lamassu.Desc, Nulls: lamassu.NullsLast},
			}},
			columns + `(t."level" IS NULL AND ((` + seen + ` < to_timestamp($1 / 1000.0) OR ` + seen + ` IS NULL) OR (` +
				seen + ` = to_timestamp($2 / 1000.0) AND t."id" > $3))) ORDER BY t."level" ASC NULLS LAST, ` + seen +
				` DESC NULLS LAST, t."id" ASC LIMIT $4`,
			[]any{7, 7, 3, 5},
		},
		{
			// One way, but nullable: column by column, since a row comparison has no place for nulls
			"one way, nullable",
			lamassu.PageQueryOptions{Limit: 5, After: map[string]any{"id": int64(3), "level": int64(2)}, Order: []lamassu.PageOrder{
				{Column: "level", Direction: lamassu.Asc, Nulls: lamassu.NullsFirst},
			}},
			columns + `(t."level" > $1 OR (t."level" = $2 AND t."id" > $3)) ORDER BY t."level" ASC NULLS FIRST, ` +
				`t."id" ASC LIMIT $4`,
			[]any{2, 2, 3, 5},
		},
		{
			// A descending key is one way and never null: a row comparison, the key in the position once
			"a descending key",
			lamassu.PageQueryOptions{Limit: 5, After: map[string]any{"id": int64(3)}, Order: []lamassu.PageOrder{
				{Column: "id", Direction: lamassu.Desc},
			}},
			columns + `t."id" < $1 ORDER BY t."id" DESC LIMIT $2`,
			[]any{3, 5},
		},
	}
}

func TestPostgresOrderedPages(t *testing.T) {
	t.Parallel()

	translator := orderedLabTranslator(t)
	full := labScope(lamassu.Filter{Op: "const", Value: true})
	full.Views = []string{"full"}

	for _, check := range orderedPageChecks() {
		query, err := translator.Page(full, check.options)
		if err != nil {
			t.Fatal(err)
		}

		if query.Text != check.text || string(mustMarshal(query.Values)) != string(mustMarshal(check.values)) {
			t.Errorf("%s: want %s %v, got %s %v", check.name, check.text, check.values, query.Text, query.Values)
		}
	}

	// Each branch is ordered and limited, and the union again by the columns as selected
	union := full
	union.Branches = []lamassu.Filter{
		{Op: "eq", Terms: []lamassu.Term{{Kind: "column", Name: "kind"}, {Kind: "value", Value: "a"}}},
		{Op: "eq", Terms: []lamassu.Term{{Kind: "column", Name: "level"}, {Kind: "value", Value: int64(1)}}},
	}

	query, err := translator.Page(union, orderedPageChecks()[0].options)
	if err != nil {
		t.Fatal(err)
	}

	if want := ` AS t ORDER BY "level" DESC NULLS LAST, date_trunc('milliseconds', "seenAt", 'UTC') ASC NULLS FIRST, ` +
		`"id" ASC LIMIT $5`; !strings.HasSuffix(query.Text, want) || strings.Count(query.Text, "NULLS FIRST") != 3 {
		t.Errorf("a union of ordered branches: %s", query.Text)
	}
}

func TestPostgresOrderedPageArguments(t *testing.T) {
	t.Parallel()

	translator := orderedLabTranslator(t)
	full := labScope(lamassu.Filter{Op: "const", Value: true})
	full.Views = []string{"full"}
	order := []lamassu.PageOrder{{Column: "seenAt", Direction: lamassu.Asc, Nulls: lamassu.NullsFirst}}

	unknown := full
	unknown.Views = []string{"nope"}

	for name, check := range map[string]struct {
		scope   lamassu.Scope
		options lamassu.PageQueryOptions
		message string
	}{
		"a position missing an order column": {
			full,
			lamassu.PageQueryOptions{Limit: 5, After: map[string]any{"id": int64(3)}, Order: order},
			"After must hold the position: seenAt",
		},
		"a column the scope's views don't show": {
			labScope(lamassu.Filter{Op: "const", Value: true}),
			lamassu.PageQueryOptions{Limit: 5, After: nil, Order: order},
			`order[0].Column "seenAt" must be a key column or a column of a required view of item`,
		},
		"a view the resource doesn't have": {
			unknown, lamassu.PageQueryOptions{Limit: 5, After: nil, Order: nil}, `the scope's view "nope" isn't a view of item`,
		},
	} {
		_, err := translator.Page(check.scope, check.options)
		expectKind(t, name, err, lamassu.KindUsage)

		if err == nil || !strings.Contains(err.Error(), check.message) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
