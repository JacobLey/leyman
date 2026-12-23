package lamassu_test

import (
	"context"
	"fmt"
	"slices"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// tasksPolicy lets a task's team see it, unless it is private to its owner.
const tasksPolicy = `{
	"lamassu": "0.3",
	"subject": "string",
	"facts": [{ "name": "teams", "type": "set<string>" }],
	"resources": {
		"task": {
			"key": ["id"],
			"columns": { "id": "integer", "team": "string", "owner": "string", "private": "boolean", "title": "string" },
			"immutable": [],
			"facts": [],
			"code": [],
			"views": {
				"card": {
					"columns": ["id", "title"],
					"allow": [
						{ "name": "owner", "condition": { "eq": [{ "column": "owner" }, { "context": "subject" }] } },
						{ "name": "team", "condition": { "and": [
							{ "in": [{ "column": "team" }, { "fact": "teams" }] },
							{ "eq": [{ "column": "private" }, { "literal": false }] }
						] } }
					],
					"deny": [],
					"boundary": []
				}
			}
		}
	}
}`

// tasks are the rows of a table, in the order of their key.
func tasks() []map[string]any {
	return []map[string]any{
		{"id": 1, "team": "web", "owner": "ada", "private": false, "title": "Fix the header"},
		{"id": 2, "team": "web", "owner": "bob", "private": true, "title": "Plan the offsite"},
		{"id": 3, "team": "api", "owner": "bob", "private": false, "title": "Rotate the keys"},
		{"id": 4, "team": "web", "owner": "bob", "private": false, "title": "Update the logo"},
	}
}

// taskGate is a gate for ada, who is in the web team, as an app makes one for each request.
func taskGate(ctx context.Context) (*lamassu.Policy, *lamassu.Gate) {
	policy, err := lamassu.ParsePolicy([]byte(tasksPolicy), nil)
	if err != nil {
		panic(err)
	}

	gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"},
		Now:       time.Now(),
		Audit:     func(context.Context, lamassu.AuditEntry) error { return nil },
		Sources: lamassu.Sources{
			Facts: map[string]lamassu.FactLoader{
				// SELECT team FROM members WHERE user_id = $1, in an app
				"teams": func(context.Context, lamassu.LoaderContext) (any, error) { return []string{"web"}, nil },
			},
			Resources: nil,
		},
	})
	if err != nil {
		panic(err)
	}

	return policy, gate
}

func card() lamassu.Views {
	return lamassu.Views{Required: []string{"card"}, Optional: nil}
}

// Filter returns the rows the principal may see, with the columns of the views asked for, and counts the rest.
func ExampleGate_Filter() {
	ctx := context.Background()
	_, gate := taskGate(ctx)

	filtered, err := gate.Filter(ctx, "task", tasks(), card())
	if err != nil {
		panic(err)
	}

	for _, row := range filtered.Visible {
		fmt.Println(row["id"], row["title"])
	}

	fmt.Println("denied:", filtered.DeniedCount)
	// Output:
	// 1 Fix the header
	// 4 Update the logo
	// denied: 2
}

// A scope narrows a query to the rows the gate could allow. NewPostgresTranslator writes it as SQL, given where each
// column is.
func ExampleGate_Scope() {
	ctx := context.Background()
	policy, gate := taskGate(ctx)

	// Made once, at startup
	translator, err := lamassu.NewPostgresTranslator(policy, lamassu.PostgresBindings{
		"task": {
			Schema: "", Table: "tasks", Timestamptz: nil, Facts: nil,
			Columns: map[string]string{
				"id": "id", "team": "team", "owner": "owner_id", "private": "is_private", "title": "title",
			},
		},
	})
	if err != nil {
		panic(err)
	}

	scope, err := gate.Scope(ctx, "task", []string{"card"})
	if err != nil {
		panic(err)
	}

	// For a query of the app's own. translator.Page writes a whole one, for a fetcher
	where, err := translator.Where(scope, lamassu.WhereOptions{Alias: "t", FirstParameter: 0, Shape: lamassu.PostgresShapeIn})
	if err != nil {
		panic(err)
	}

	fmt.Println("SELECT id, title FROM tasks t WHERE " + where.Text)
	fmt.Println(where.Values...)
	// Output:
	// SELECT id, title FROM tasks t WHERE (t."owner_id" = $1 OR (t."team" = ANY($2) AND t."is_private" = $3))
	// ada [web] false
}

// Page asks a fetcher for candidates until it has a page of rows the principal may see, however many it has to skip.
func ExampleGate_Page() {
	ctx := context.Background()
	_, gate := taskGate(ctx)

	// An app runs translator.Page(request.Scope, ...) here, as in the example of Scope. The gate decides every row a
	// fetcher returns, so one that ignores the scope is slower, and not wrong
	fetch := func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		rows := tasks()
		if request.After != nil {
			after := slices.IndexFunc(rows, func(row map[string]any) bool {
				return fmt.Sprint(row["id"]) == fmt.Sprint(request.After["id"])
			})
			rows = rows[after+1:]
		}

		return lamassu.RowCandidates(rows[:min(request.Limit, len(rows))]), nil
	}

	var after any

	for {
		page, err := gate.Page(ctx, "task", lamassu.PageOptions{
			Views: card(), Fetch: fetch, Limit: 1, After: after, MaxFetches: 5, BatchSize: 2, Order: nil,
			// A cursor names a row the caller may not see, so an app seals it: SealedCursors
			Cursor: lamassu.UnsafePlainCursors(),
		})
		if err != nil {
			panic(err)
		}

		fmt.Println(len(page.Visible), "visible:", page.Visible[0]["title"])

		if page.NextCursor == nil {
			return
		}

		after = page.NextCursor
	}
	// Output:
	// 1 visible: Fix the header
	// 1 visible: Update the logo
}
