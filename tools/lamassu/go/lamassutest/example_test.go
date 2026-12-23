package lamassutest_test

import (
	"context"
	"fmt"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
	"github.com/JacobLey/leyman/tools/lamassu/go/lamassutest"
)

// A fetcher that finds fewer rows than the gate allows hides them from every page, and no error says so. Against a
// table whose rows the test wrote, CheckCandidates names them.
func ExampleCheckCandidates() {
	ctx := context.Background()

	policy, err := lamassu.ParsePolicy([]byte(`{
		"lamassu": "0.3", "subject": "string", "facts": [],
		"resources": { "note": {
			"key": ["id"], "columns": { "id": "integer", "owner": "string", "public": "boolean" },
			"immutable": [], "facts": [], "code": [],
			"views": { "card": {
				"columns": ["id"], "deny": [], "boundary": [],
				"allow": [
					{ "name": "owner", "condition": { "eq": [{ "column": "owner" }, { "context": "subject" }] } },
					{ "name": "public", "condition": { "eq": [{ "column": "public" }, { "literal": true }] } }
				]
			} }
		} }
	}`), nil)
	if err != nil {
		panic(err)
	}

	gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.Now(), Sources: lamassu.Sources{Facts: nil, Resources: nil},
		Audit: func(context.Context, lamassu.AuditEntry) error { return nil },
	})
	if err != nil {
		panic(err)
	}

	rows := []map[string]any{
		{"id": 1, "owner": "ada", "public": false},
		{"id": 2, "owner": "bob", "public": true},
		{"id": 3, "owner": "bob", "public": false},
	}

	err = lamassutest.CheckCandidates(ctx, lamassutest.CandidatesCheck{
		Policy: policy, Gate: gate, Resource: "note", Views: []string{"card"}, Rows: rows,
		// SELECT * FROM notes WHERE owner = $1, which forgot the public ones
		Fetch: func(context.Context, lamassu.CandidateRequest) (lamassu.Candidates, error) {
			return lamassu.RowCandidates(rows[:1]), nil
		},
		BatchSize: 0, MayReturnMore: false,
	})
	fmt.Println(err)
	// Output:
	// The candidate fetcher of note disagrees with the gate:
	//   missed {"id":2}, which the gate allows
}
