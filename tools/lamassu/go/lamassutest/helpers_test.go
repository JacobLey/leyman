package lamassutest_test

import (
	"context"
	"errors"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
	"github.com/JacobLey/leyman/tools/lamassu/go/lamassutest"
)

// The test policy. item: base allows rows of kind a, and boundary the subject also those it owns; full allows even ids (a
// code rule, so its scope isn't exact); pinned's boundary rule reads a fact its allow rule doesn't; facts reads every fact, so each is listed among the tiers. part: a composite
// key, a boolean fact keyed by a nullable column, and a relational fact only a write rule reads.
const policyText = `{
	"lamassu": "0.3",
	"subject": "integer",
	"facts": [{"name": "kinds", "type": "set<string>"}],
	"resources": {
		"item": {
			"key": ["id"],
			"columns": {"id": "integer", "kind": "string?", "ownerId": "integer?"},
			"immutable": [],
			"facts": [
				{"name": "labels", "key": ["id"], "type": "set<string>", "relation": "key"},
				{"name": "members", "key": ["id"], "type": "set<integer>", "relation": "key"},
				{"name": "grant", "key": ["id"], "type": {"fields": {"level": "integer?"}, "nullable": true},
					"relation": "keyAndSubject"},
				{"name": "pinned", "key": ["id"], "type": "boolean", "relation": "key"},
				{"name": "opaque", "key": ["id"], "type": "set<string>"}
			],
			"code": [{"name": "even", "columns": ["id"], "facts": []}],
			"views": {
				"base": {
					"columns": ["id", "kind"],
					"allow": [{"name": "a", "condition": {"eq": [{"column": "kind"}, {"literal": "a"}]}}],
					"deny": [],
					"boundary": [
						{"name": "a", "condition": {"eq": [{"column": "kind"}, {"literal": "a"}]}},
						{"name": "owned", "condition": {"eq": [{"column": "ownerId"}, {"context": "subject"}]}}
					]
				},
				"full": {
					"columns": ["id"],
					"allow": [{"name": "even", "condition": {"code": "even"}}],
					"deny": [],
					"boundary": []
				},
				"pinned": {
					"columns": ["id"],
					"allow": [{"name": "a", "condition": {"eq": [{"column": "kind"}, {"literal": "a"}]}}],
					"deny": [],
					"boundary": [{"name": "pinned", "condition": {"eq": [{"fact": "pinned"}, {"literal": true}]}}]
				},
				"facts": {
					"columns": ["id"],
					"allow": [
						{"name": "labeled", "condition": {"in": [{"literal": "x"}, {"fact": "labels"}]}},
						{"name": "member", "condition": {"in": [{"context": "subject"}, {"fact": "members"}]}},
						{"name": "granted", "condition": {"isNull": {"fact": "grant"}}},
						{"name": "pinned", "condition": {"eq": [{"fact": "pinned"}, {"literal": true}]}},
						{"name": "opaque", "condition": {"in": [{"literal": "x"}, {"fact": "opaque"}]}},
						{"name": "kinds", "condition": {"in": [{"column": "kind"}, {"fact": "kinds"}]}}
					],
					"deny": [],
					"boundary": []
				}
			}
		},
		"part": {
			"key": ["ws", "id"],
			"columns": {"ws": "integer", "id": "integer", "ownerId": "integer?"},
			"immutable": [],
			"facts": [
				{"name": "tagged", "key": ["ws", "ownerId"], "type": "boolean", "relation": "key"},
				{"name": "flagged", "key": ["ws", "id"], "type": "boolean", "relation": "key"}
			],
			"code": [],
			"views": {
				"read": {
					"columns": ["ws", "id"],
					"allow": [
						{"name": "first", "condition": {"eq": [{"column": "ws"}, {"literal": 1}]}},
						{"name": "tagged", "condition": {"eq": [{"fact": "tagged"}, {"literal": true}]}}
					],
					"deny": [],
					"boundary": []
				}
			},
			"writes": {
				"target": "read",
				"references": {},
				"groups": {"owner": {"columns": ["ownerId"], "rules": {"allow": [], "deny": []}}},
				"create": {
					"rules": {
						"allow": [{"name": "flagged", "condition": {"eq": [{"fact": "flagged"}, {"literal": true}]}}],
						"deny": []
					},
					"after": {"mayLoseVisibility": "a test"}
				},
				"update": {"allow": [], "deny": []},
				"delete": {"allow": [], "deny": []},
				"ops": {}
			}
		}
	}
}`

// errTest is an error of the code under test, which a check must hand back.
var errTest = errors.New("the code under test failed")

func testPolicy(t *testing.T) *lamassu.Policy {
	t.Helper()

	policy, err := lamassu.ParsePolicy([]byte(policyText), lamassu.CodeRules{"item": {
		"even": func(row, _ map[string]any, _ lamassu.RuleContext) (bool, error) {
			id, _ := row["id"].(int64)

			return id%2 == 0, nil
		},
	}})
	if err != nil {
		t.Fatal(err)
	}

	return policy
}

func noAudit(context.Context, lamassu.AuditEntry) error {
	return nil
}

// gateOptions are a gate's options without a principal, over a memory world with nothing in it.
func gateOptions() lamassu.GateOptions {
	return lamassu.GateOptions{
		Principal: nil, Now: time.UnixMilli(0), Sources: lamassutest.NewMemorySources(lamassutest.MemoryWorld{Facts: nil, Resources: nil}).Sources,
		Audit: noAudit,
	}
}

func newGate(t *testing.T, policy *lamassu.Policy, principal lamassu.Principal) *lamassu.Gate {
	t.Helper()

	options := gateOptions()
	options.Principal = principal

	gate, err := lamassu.NewGate(t.Context(), policy, options)
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

func newRandom(seed uint64) *rand.Rand {
	return rand.New(rand.NewPCG(seed, 4)) //nolint:gosec // Seeded, so every run draws the same
}

// randomRows are up to most rows of item with ids 1 to n, in a random order: kind a, b or null, and owned by subject 1,
// 2 or no one.
func randomRows(random *rand.Rand, most int) []map[string]any {
	rows := make([]map[string]any, random.IntN(most+1))
	for index := range rows {
		rows[index] = map[string]any{
			"id":      int64(index + 1),
			"kind":    []any{"a", "b", nil}[random.IntN(3)],
			"ownerId": []any{int64(1), int64(2), nil}[random.IntN(3)],
		}
	}

	random.Shuffle(len(rows), func(i, j int) { rows[i], rows[j] = rows[j], rows[i] })

	return rows
}

// The reference model of item, written apart from the policy.
func userAllows(row map[string]any, view string) bool {
	if view == "base" {
		return row["kind"] == "a"
	}

	id, _ := row["id"].(int64)

	return id%2 == 0
}

func boundaryAllows(row map[string]any, view string, subject int64) bool {
	return view == "base" && (row["kind"] == "a" || row["ownerId"] == subject)
}

func idOf(row map[string]any) string {
	id, _ := row["id"].(int64)

	return `{"id":` + strconv.FormatInt(id, 10) + `}`
}

// byID sorts rows by id, as a fetcher orders them.
func byID(rows []map[string]any) []map[string]any {
	sorted := slices.Clone(rows)
	slices.SortFunc(sorted, func(left, right map[string]any) int {
		leftID, _ := left["id"].(int64)
		rightID, _ := right["id"].(int64)

		return int(leftID - rightID)
	})

	return sorted
}

// expectFailures expects a check to fail with exactly these failures, under this heading.
func expectFailures(t *testing.T, err error, heading string, failures []string) {
	t.Helper()

	var checkErr *lamassutest.CheckError
	if !errors.As(err, &checkErr) {
		t.Fatalf("expected a CheckError, got %v", err)
	}

	if checkErr.Check != heading || !slices.Equal(checkErr.Failures, failures) {
		t.Fatalf("expected %q with %q, got %q with %q", heading, failures, checkErr.Check, checkErr.Failures)
	}

	if message := heading + ":\n  " + strings.Join(failures, "\n  "); err.Error() != message {
		t.Fatalf("expected the message %q, got %q", message, err.Error())
	}
}

// expectHolds expects a check to hold.
func expectHolds(t *testing.T, err error) {
	t.Helper()

	if err != nil {
		t.Fatalf("expected the check to hold, got %v", err)
	}
}

// expectError expects an error that is target, and no CheckError.
func expectError(t *testing.T, err, target error) {
	t.Helper()

	var checkErr *lamassutest.CheckError
	if !errors.Is(err, target) || errors.As(err, &checkErr) {
		t.Fatalf("expected %v, got %v", target, err)
	}
}
