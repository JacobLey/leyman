package lamassu_test

// Benchmarks of the calls that take many rows at once, at sizes where a scan per row would show: each call's time
// should grow about linearly with its rows. Run them from tools/lamassu/go with
//
//	go test -run '^$' -bench . -benchmem
//
// Sources answer from memory, so the numbers are the gate's own cost.

import (
	"context"
	"fmt"
	"strconv"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

func benchSizes() []int {
	return []int{1000, 10000, 50000}
}

// benchPolicy has documents seen by their owner, through a folder of one of the subject's teams, or when shared, and
// hidden by a hold: so most rows reach a row fact, a related row and a deny fact.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func benchPolicy(tb testing.TB) *lamassu.Policy {
	tb.Helper()

	owner := lamassu.Rule{Name: "owner", Condition: lamassu.Eq(lamassu.Col("owner"), lamassu.Subject())}
	onlyOwner := lamassu.RuleSetInput{Allow: []lamassu.Rule{owner}}

	policy, err := lamassu.DefinePolicy(lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: lamassu.TypeString,
		Facts:   []lamassu.FactInput{{Name: "teams", Type: lamassu.TypeStringSet}},
		Resources: map[string]lamassu.ResourceInput{
			"folder": {
				Key: []string{"id"}, Columns: map[string]lamassu.ValueType{"id": "string", "team": "string"},
				Views: map[string]lamassu.ViewInput{"card": {Columns: []string{"id"}, Allow: []lamassu.Rule{
					{Name: "team", Condition: lamassu.In(lamassu.Col("team"), lamassu.Fact("teams"))},
				}}},
			},
			"doc": {
				Key: []string{"id"},
				Columns: map[string]lamassu.ValueType{
					"id": "string", "folder": "string", "owner": "string", "title": "string",
				},
				Facts: []lamassu.RowFactInput{
					{Name: "shared", Key: []string{"id"}, Type: lamassu.TypeStringSet},
					{Name: "hold", Key: []string{"id"}, Type: lamassu.TypeBoolean},
				},
				Views: map[string]lamassu.ViewInput{"card": {
					Columns: []string{"id", "title"},
					Allow: []lamassu.Rule{
						owner,
						{Name: "folder", Condition: lamassu.Visible("folder.card", "folder")},
						{Name: "shared", Condition: lamassu.In(lamassu.Subject(), lamassu.Fact("shared"))},
					},
					Deny: []lamassu.Rule{{Name: "hold", Condition: lamassu.Is(lamassu.Fact("hold"))}},
				}},
				Writes: &lamassu.WritesInput{
					Target: "card",
					Groups: map[string]lamassu.Group{
						"text": lamassu.RuleGroup{Columns: []string{"title", "folder", "owner"}, Rules: onlyOwner},
					},
					Create: lamassu.CreateInput{Rules: onlyOwner, After: lamassu.KeepsVisible("card")},
					Update: lamassu.RuleSetInput{Allow: []lamassu.Rule{{Name: "any", Condition: lamassu.Constant(true)}}},
					Delete: onlyOwner,
					Ops: map[string]lamassu.OpInput{
						"retitle": {Groups: []string{"text"}, After: lamassu.KeepsVisible("card")},
					},
				},
			},
		},
	}), nil)
	if err != nil {
		tb.Fatal(err)
	}

	return policy
}

// benchDocs are n documents: every tenth is ada's, and the rest are bob's, in one of 50 folders (half of them of
// ada's team) or, when hidden, all in a folder she can't see.
func benchDocs(n int, hidden bool) []map[string]any {
	rows := make([]map[string]any, n)

	for index := range rows {
		owner := "bob"
		if index%10 == 0 {
			owner = "ada"
		}

		folder := index % 50
		if hidden {
			folder = 1
		}

		rows[index] = map[string]any{
			"id": fmt.Sprintf("d%07d", index), "folder": "f" + strconv.Itoa(folder), "owner": owner, "title": "t",
		}
	}

	return rows
}

func answerEach(value func(key map[string]any) any) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			answers[index] = lamassu.AnswerOf(value(key))
		}

		return answers, nil
	}
}

func folderOf(key map[string]any) any {
	folder, _ := key["id"].(string)

	team := "odd"
	if (folder[len(folder)-1]-'0')%2 == 0 {
		team = "even"
	}

	return map[string]any{"id": folder, "team": team}
}

func benchGate(b *testing.B, policy *lamassu.Policy, byID map[any]map[string]any) *lamassu.Gate {
	b.Helper()

	gate, err := lamassu.NewGate(b.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1), Audit: noAudit,
		Sources: lamassu.Sources{
			Facts: map[string]lamassu.FactLoader{"teams": fact([]any{"even"})},
			Resources: map[string]lamassu.ResourceSources{
				"folder": {Load: answerEach(folderOf), Facts: nil},
				"doc": {
					Load: answerEach(func(key map[string]any) any { return byID[key["id"]] }),
					Facts: map[string]lamassu.BatchLoader{
						"shared": answerEach(func(map[string]any) any { return []any{} }),
						"hold":   answerEach(func(map[string]any) any { return false }),
					},
				},
			},
		},
	})
	if err != nil {
		b.Fatal(err)
	}

	return gate
}

func indexByID(rows []map[string]any) map[any]map[string]any {
	byID := make(map[any]map[string]any, len(rows))
	for _, row := range rows {
		byID[row["id"]] = row
	}

	return byID
}

func BenchmarkFilter(b *testing.B) {
	policy := benchPolicy(b)
	card := lamassu.Views{Required: []string{"card"}, Optional: nil}

	for _, size := range benchSizes() {
		rows := benchDocs(size, false)
		byID := indexByID(rows)

		b.Run(strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()

			for b.Loop() {
				result, err := benchGate(b, policy, byID).Filter(b.Context(), "doc", rows, card)
				if err != nil || len(result.Visible) == 0 {
					b.Fatal(err)
				}
			}
		})
	}
}

func BenchmarkCountVisible(b *testing.B) {
	policy := benchPolicy(b)

	for _, size := range benchSizes() {
		rows := benchDocs(size, true)
		byID := indexByID(rows)
		position := make(map[any]int, size)

		for index, row := range rows {
			position[row["id"]] = index
		}

		fetch := func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) { //nolint:unparam // A Fetcher may fail; this one never does
			start := 0
			if request.After != nil {
				start = position[request.After["id"]] + 1
			}

			return lamassu.RowCandidates(rows[start:min(start+request.Limit, len(rows))]), nil
		}

		b.Run(strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()

			for b.Loop() {
				count, err := benchGate(b, policy, byID).CountVisible(b.Context(), "doc", lamassu.CountOptions{
					Views: []string{"card"}, Fetch: fetch, Cursor: lamassu.UnsafePlainCursors(), After: nil,
					BatchSize: 500, MaxFetches: size,
				})
				if err != nil || count.Count != size/10 {
					b.Fatal(count, err)
				}
			}
		})
	}
}

func BenchmarkAuthorizeMany(b *testing.B) {
	policy := benchPolicy(b)

	for _, size := range benchSizes() {
		rows := benchDocs(size*10, false)
		byID := indexByID(rows)
		keys := make([]map[string]any, 0, size)

		for index := 0; index < len(rows); index += 10 {
			keys = append(keys, map[string]any{"id": rows[index]["id"]})
		}

		b.Run(strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()

			for b.Loop() {
				decided, err := benchGate(b, policy, byID).AuthorizeMany(b.Context(), "doc", lamassu.WriteManyRequest{
					Op: "retitle", Rows: nil, Keys: keys, Patch: map[string]any{"title": "new"}, Views: []string{"card"},
					Optional: nil, Mode: lamassu.WriteAllOrNothing,
				})
				if err != nil || decided.Outcome != lamassu.WriteApproved {
					b.Fatal(decided.Outcome, err)
				}
			}
		})
	}
}
