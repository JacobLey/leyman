package lamassu_test

// Benchmarks of creating a gate and of the calls that take many rows at once, at sizes where a scan per row would
// show: each call's time should grow about linearly with its rows. Run them from tools/lamassu/go with
//
//	go test -run '^$' -bench . -benchmem -benchtime 2s
//
// Sources answer from memory, so the numbers are the gate's own cost. allocs/op, B/op and retained-B/row repeat from
// run to run; ns/op depends on what else the machine runs. BenchmarkRetained reports what a live gate keeps after a
// call, per row, which its memo holds for the gate's lifetime; run it alone with
//
//	go test -run '^$' -bench Retained -benchtime 3x

import (
	"context"
	"fmt"
	"runtime"
	"strconv"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

func benchSizes() []int {
	return []int{1000, 10000, 50000}
}

// filterSizes go down to a page's worth of rows, where a gate's fixed costs show.
func filterSizes() []int {
	return []int{25, 100, 1000, 10000, 50000}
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

// answerEach is a row fact loader answering each key with a value.
func answerEach(value func(key map[string]any) any) lamassu.RowFactLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			answers[index] = lamassu.Answer{Key: key, Value: value(key)}
		}

		return answers, nil
	}
}

// loadEach is a row loader finding each key's row, or nil.
func loadEach(find func(key map[string]any) map[string]any) lamassu.RowLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]map[string]any, error) {
		rows := make([]map[string]any, len(keys))
		for index, key := range keys {
			rows[index] = find(key)
		}

		return rows, nil
	}
}

func folderOf(key map[string]any) map[string]any {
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
				"folder": {Load: loadEach(folderOf), Facts: nil},
				"doc": {
					Load: loadEach(func(key map[string]any) map[string]any { return byID[key["id"]] }),
					Facts: map[string]lamassu.RowFactLoader{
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

func BenchmarkNewGate(b *testing.B) {
	policy := benchPolicy(b)
	byID := indexByID(benchDocs(1, false))

	b.ReportAllocs()

	for b.Loop() {
		benchGate(b, policy, byID)
	}
}

func BenchmarkFilter(b *testing.B) {
	policy := benchPolicy(b)
	card := lamassu.Views{Required: []string{"card"}, Optional: nil}

	for _, size := range filterSizes() {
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

// fetchAfter is a fetcher of rows in their order, each batch after the key of the request's After.
func fetchAfter(rows []map[string]any) lamassu.Fetcher {
	position := make(map[any]int, len(rows))

	for index, row := range rows {
		position[row["id"]] = index
	}

	return func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		start := 0
		if request.After != nil {
			start = position[request.After["id"]] + 1
		}

		return lamassu.RowCandidates(rows[start:min(start+request.Limit, len(rows))]), nil
	}
}

// BenchmarkPage takes the first page from a new gate, as a request does. One document in ten is visible, so a page
// walks about ten times its limit in candidates: in batches of the limit (BatchSize zero), in the fetcher's order,
// with plain cursors, and with fetches enough never to run out.
func BenchmarkPage(b *testing.B) {
	policy := benchPolicy(b)
	rows := benchDocs(10000, true)
	byID := indexByID(rows)
	fetch := fetchAfter(rows)

	for _, size := range []int{25, 100} {
		b.Run(strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()

			for b.Loop() {
				page, err := benchGate(b, policy, byID).Page(b.Context(), "doc", lamassu.PageOptions{
					Views: lamassu.Views{Required: []string{"card"}, Optional: nil}, Fetch: fetch,
					Cursor: lamassu.UnsafePlainCursors(), Limit: size, After: nil, Order: nil, BatchSize: 0,
					MaxFetches: 1000,
				})
				if err != nil || len(page.Visible) != size {
					b.Fatal(len(page.Visible), err)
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
		fetch := fetchAfter(rows)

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

// ownKeys are the keys of ada's documents among rows: every tenth.
func ownKeys(rows []map[string]any) []map[string]any {
	keys := make([]map[string]any, 0, len(rows)/10)

	for index := 0; index < len(rows); index += 10 {
		keys = append(keys, map[string]any{"id": rows[index]["id"]})
	}

	return keys
}

func authorizeRetitle(b *testing.B, gate *lamassu.Gate, keys []map[string]any) {
	b.Helper()

	decided, err := gate.AuthorizeMany(b.Context(), "doc", lamassu.WriteManyRequest{
		Op: "retitle", Rows: nil, Keys: keys, Patch: map[string]any{"title": "new"}, Views: []string{"card"},
		Optional: nil, Mode: lamassu.WriteAllOrNothing,
	})
	if err != nil || decided.Outcome != lamassu.WriteApproved {
		b.Fatal(decided.Outcome, err)
	}
}

func BenchmarkAuthorizeMany(b *testing.B) {
	policy := benchPolicy(b)

	for _, size := range benchSizes() {
		rows := benchDocs(size*10, false)
		byID := indexByID(rows)
		keys := ownKeys(rows)

		b.Run(strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()

			for b.Loop() {
				authorizeRetitle(b, benchGate(b, policy, byID), keys)
			}
		})
	}
}

// heapAfterGC is the heap in use once a collection has finished: the second collection frees what the first left for
// finalizers.
func heapAfterGC() uint64 {
	runtime.GC()
	runtime.GC()

	var stats runtime.MemStats

	runtime.ReadMemStats(&stats)

	return stats.HeapAlloc
}

// retained reports what a gate made and called by call keeps once the call returns, per row: the heap after it,
// with the gate alive and the call's result dropped, less the heap before it. Each iteration measures a gate of its
// own, and the metric is their mean.
func retained(b *testing.B, rows int, call func() *lamassu.Gate) {
	b.Helper()

	total := 0.0

	for b.Loop() {
		before := heapAfterGC()
		gate := call()
		after := heapAfterGC()

		runtime.KeepAlive(gate)

		total += float64(int64(after)-int64(before)) / float64(rows) //nolint:gosec // Heap sizes fit an int64
	}

	b.ReportMetric(total/float64(b.N), "retained-B/row")
}

func BenchmarkRetained(b *testing.B) {
	policy := benchPolicy(b)
	card := lamassu.Views{Required: []string{"card"}, Optional: nil}

	for _, size := range []int{10000, 100000} {
		rows := benchDocs(size, false)
		byID := indexByID(rows)

		b.Run("Filter/"+strconv.Itoa(size), func(b *testing.B) {
			retained(b, size, func() *lamassu.Gate {
				gate := benchGate(b, policy, byID)
				if _, err := gate.Filter(b.Context(), "doc", rows, card); err != nil {
					b.Fatal(err)
				}

				return gate
			})
		})
	}

	rows := benchDocs(100000, false)
	byID := indexByID(rows)
	keys := ownKeys(rows)

	b.Run("AuthorizeMany/10000", func(b *testing.B) {
		retained(b, len(keys), func() *lamassu.Gate {
			gate := benchGate(b, policy, byID)
			authorizeRetitle(b, gate, keys)

			return gate
		})
	})
}
