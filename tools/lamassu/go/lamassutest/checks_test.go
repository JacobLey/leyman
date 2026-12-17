package lamassutest_test

import (
	"context"
	"fmt"
	"slices"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
	"github.com/JacobLey/leyman/tools/lamassu/go/lamassutest"
)

const fetchedHeading = "The candidate fetcher of item disagrees with the gate"

// fetching is a fetcher of the rows a query returns.
func fetching(query func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error)) lamassu.Fetcher {
	return func(ctx context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		rows, err := query(ctx, request)

		return lamassu.RowCandidates(rows), err
	}
}

// fetchingKeys is a fetcher of the keys of the rows a query returns.
func fetchingKeys(query func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error)) lamassu.Fetcher {
	return func(ctx context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		rows, err := query(ctx, request)

		keys := make([]map[string]any, len(rows))
		for index, row := range rows {
			keys[index] = map[string]any{"id": row["id"]}
		}

		return lamassu.KeyCandidates(keys), err
	}
}

// queryOf is a query over a table: its rows by id, after the key it is given.
func queryOf(table []map[string]any) func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error) {
	sorted := byID(table)

	return func(_ context.Context, request lamassu.CandidateRequest) ([]map[string]any, error) {
		out := []map[string]any{}

		for _, row := range sorted {
			if len(out) == request.Limit {
				break
			}

			id, _ := row["id"].(int64)
			after, _ := request.After["id"].(int64)

			if request.After == nil || id > after {
				out = append(out, row)
			}
		}

		return out, nil
	}
}

func candidatesCheck(t *testing.T, rows []map[string]any, batchSize int) lamassutest.CandidatesCheck {
	t.Helper()

	return lamassutest.CandidatesCheck{
		Policy: testPolicy(t), Gate: newGate(t, testPolicy(t), lamassu.User{ID: int64(1)}), Resource: "item",
		Views: []string{"base"}, Rows: rows, Fetch: fetching(queryOf(nil)), BatchSize: batchSize, MayReturnMore: false,
	}
}

func TestCheckCandidatesAgreesWithTheGate(t *testing.T) {
	t.Parallel()

	random := newRandom(20261216)

	for range 40 {
		rows := randomRows(random, 12)
		allowed := []map[string]any{}
		ruledOut := []string{}

		for _, row := range byID(rows) {
			if userAllows(row, "base") {
				allowed = append(allowed, row)
			} else {
				ruledOut = append(ruledOut, "returned "+idOf(row)+", which the exact scope rules out")
			}
		}

		// A fetcher of keys is checked as one of rows
		for _, fetcher := range []func(func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error),
		) lamassu.Fetcher{fetching, fetchingKeys} {
			check := candidatesCheck(t, rows, random.IntN(5))
			checkAgainstTheGate(t, check, fetcher, allowed, ruledOut, random.IntN(max(len(allowed), 1)))
		}
	}
}

// checkAgainstTheGate checks fetchers of the allowed rows, of every row, and of the allowed rows but one.
func checkAgainstTheGate(t *testing.T, check lamassutest.CandidatesCheck,
	fetcher func(func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error)) lamassu.Fetcher,
	allowed []map[string]any, ruledOut []string, dropped int,
) {
	t.Helper()

	check.Fetch = fetcher(queryOf(allowed))
	expectHolds(t, lamassutest.CheckCandidates(t.Context(), check))

	check.Fetch = fetcher(queryOf(check.Rows))
	if len(ruledOut) == 0 {
		expectHolds(t, lamassutest.CheckCandidates(t.Context(), check))
	} else {
		expectFailures(t, lamassutest.CheckCandidates(t.Context(), check), fetchedHeading, ruledOut)
	}

	// A fetcher that ignores the scope is fine when said so, and when the scope isn't exact
	check.MayReturnMore = true
	expectHolds(t, lamassutest.CheckCandidates(t.Context(), check))

	check.MayReturnMore = false
	check.Views = []string{"full"}
	expectHolds(t, lamassutest.CheckCandidates(t.Context(), check))

	if len(allowed) > 0 {
		check.Views = []string{"base"}
		check.Fetch = fetcher(queryOf(slices.Delete(slices.Clone(allowed), dropped, dropped+1)))
		expectFailures(t, lamassutest.CheckCandidates(t.Context(), check), fetchedHeading,
			[]string{"missed " + idOf(allowed[dropped]) + ", which the gate allows"})
	}
}

func TestCheckCandidatesHoldsAFetcherToItsContract(t *testing.T) {
	t.Parallel()

	rows := []map[string]any{
		{"id": int64(1), "kind": "a", "ownerId": nil},
		{"id": int64(2), "kind": "a", "ownerId": nil},
		{"id": int64(3), "kind": "b", "ownerId": nil},
		{"id": int64(4), "kind": "b", "ownerId": nil},
	}

	// No more batches than the rows fill: three of two for four rows
	calls := 0
	check := candidatesCheck(t, rows, 2)
	check.Fetch = fetching(func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error) {
		calls++

		return rows[:2], nil
	})
	expectFailures(t, lamassutest.CheckCandidates(t.Context(), check), fetchedHeading, []string{
		`returned {"id":1} again`, `returned {"id":2} again`, `returned {"id":1} again`, `returned {"id":2} again`,
		"returned more batches of 2 than 4 rows fill",
	})

	if calls != 3 {
		t.Fatalf("expected 3 fetches, got %d", calls)
	}

	// A batch longer than asked for, which still ends
	check.Fetch = fetching(func(_ context.Context, request lamassu.CandidateRequest) ([]map[string]any, error) {
		if request.After != nil {
			return nil, nil
		}

		return rows[:3], nil
	})
	expectFailures(t, lamassutest.CheckCandidates(t.Context(), check), fetchedHeading, []string{
		"returned 3 candidates, more than the 2 asked for", `returned {"id":3}, which the exact scope rules out`,
	})

	// The fetcher is asked for 50 at a time by default, and with the gate's scope
	check = candidatesCheck(t, rows, 0)
	check.Fetch = fetching(func(_ context.Context, request lamassu.CandidateRequest) ([]map[string]any, error) {
		if request.Limit != 50 || request.Scope.Resource != "item" || !request.Scope.Exact {
			t.Fatalf("unexpected request %+v", request)
		}

		return rows[:2], nil
	})
	expectHolds(t, lamassutest.CheckCandidates(t.Context(), check))
}

func TestCheckCandidatesRefusesWhatItCantUse(t *testing.T) {
	t.Parallel()

	rows := []map[string]any{{"id": int64(1), "kind": "a", "ownerId": nil}}

	for label, change := range map[string]func(*lamassutest.CandidatesCheck){
		"no policy":             func(check *lamassutest.CandidatesCheck) { check.Policy = nil },
		"no gate":               func(check *lamassutest.CandidatesCheck) { check.Gate = nil },
		"no fetcher":            func(check *lamassutest.CandidatesCheck) { check.Fetch = nil },
		"a negative batch size": func(check *lamassutest.CandidatesCheck) { check.BatchSize = -1 },
		"an unknown resource":   func(check *lamassutest.CandidatesCheck) { check.Resource = "nope" },
		"an unknown view":       func(check *lamassutest.CandidatesCheck) { check.Views = []string{"nope"} },
		"rows missing a column": func(check *lamassutest.CandidatesCheck) { check.Rows = []map[string]any{{"id": 1}} },
	} {
		t.Run(label, func(t *testing.T) {
			t.Parallel()

			check := candidatesCheck(t, rows, 1)
			check.Fetch = fetching(queryOf(rows))
			change(&check)

			err := lamassutest.CheckCandidates(t.Context(), check)

			kind := lamassu.ErrUsage
			if label == "rows missing a column" {
				kind = lamassu.ErrRow
			}

			expectError(t, err, kind)
		})
	}

	check := candidatesCheck(t, rows, 1)
	check.Fetch = fetching(func(context.Context, lamassu.CandidateRequest) ([]map[string]any, error) {
		return nil, errTest
	})
	expectError(t, lamassutest.CheckCandidates(t.Context(), check), errTest)
}

func TestCheckExactCount(t *testing.T) {
	t.Parallel()

	random := newRandom(20261217)
	gate := newGate(t, testPolicy(t), lamassu.User{ID: int64(1)})

	for range 30 {
		rows := randomRows(random, 10)
		allowed := 0

		for _, row := range rows {
			if userAllows(row, "base") {
				allowed++
			}
		}

		counted := allowed
		check := lamassutest.ExactCountCheck{
			Gate: gate, Resource: "item", Views: []string{"base"}, Rows: rows,
			Count: func(_ context.Context, scope lamassu.Scope) (int, error) {
				if !scope.Exact {
					t.Fatal("expected an exact scope")
				}

				return counted, nil
			},
		}
		expectHolds(t, lamassutest.CheckExactCount(t.Context(), check))

		counted = allowed + 1 + random.IntN(3)
		expectFailures(t, lamassutest.CheckExactCount(t.Context(), check), "The exact count of item disagrees with the gate",
			[]string{fmt.Sprintf("counted %d, and the gate allows %d", counted, allowed)})
	}

	check := lamassutest.ExactCountCheck{
		Gate: gate, Resource: "item", Views: []string{"full"}, Rows: nil,
		Count: func(context.Context, lamassu.Scope) (int, error) { return 0, nil },
	}
	expectError(t, lamassutest.CheckExactCount(t.Context(), check), lamassu.ErrUsage)

	check.Views = []string{"base"}
	check.Rows = []map[string]any{{"id": int64(1)}}
	expectError(t, lamassutest.CheckExactCount(t.Context(), check), lamassu.ErrRow)

	check.Count = func(context.Context, lamassu.Scope) (int, error) { return 0, errTest }
	expectError(t, lamassutest.CheckExactCount(t.Context(), check), errTest)

	check.Count = nil
	expectError(t, lamassutest.CheckExactCount(t.Context(), check), lamassu.ErrUsage)

	check.Gate = nil
	expectError(t, lamassutest.CheckExactCount(t.Context(), check), lamassu.ErrUsage)
}

func TestCompareWithReference(t *testing.T) {
	t.Parallel()

	random := newRandom(20261218)
	gate := newGate(t, testPolicy(t), lamassu.User{ID: int64(1)})
	views := []string{"base", "full"}

	for range 30 {
		rows := randomRows(random, 10)
		comparison := lamassutest.ReferenceComparison{
			Policy: testPolicy(t), Gate: gate, Resource: "item", Views: views, Rows: rows, Reference: userAllows,
		}
		expectHolds(t, lamassutest.CompareWithReference(t.Context(), comparison))

		// A reference that is wrong for some rows and views, each a failure, view by view
		wrong := map[string]bool{}
		failures := []string{}

		for _, view := range views {
			for _, row := range rows {
				if random.IntN(4) > 0 {
					continue
				}

				wrong[idOf(row)+view] = true
				verb := map[bool]string{true: "allows", false: "denies"}[userAllows(row, view)]
				failures = append(failures, fmt.Sprintf("%s %s: the gate %s it, the reference doesn't", idOf(row), view,
					verb))
			}
		}

		comparison.Reference = func(row map[string]any, view string) bool {
			return userAllows(row, view) != wrong[idOf(row)+view]
		}

		err := lamassutest.CompareWithReference(t.Context(), comparison)
		if len(failures) == 0 {
			expectHolds(t, err)
		} else {
			expectFailures(t, err, "The gate disagrees with the reference model of item", failures)
		}
	}

	comparison := lamassutest.ReferenceComparison{
		Policy: testPolicy(t), Gate: gate, Resource: "item", Views: views, Rows: []map[string]any{{"id": int64(1)}}, Reference: userAllows,
	}
	expectError(t, lamassutest.CompareWithReference(t.Context(), comparison), lamassu.ErrRow)

	comparison.Reference = nil
	expectError(t, lamassutest.CompareWithReference(t.Context(), comparison), lamassu.ErrUsage)

	comparison.Reference = userAllows
	comparison.Policy = nil
	expectError(t, lamassutest.CompareWithReference(t.Context(), comparison), lamassu.ErrUsage)

	comparison.Gate = nil
	expectError(t, lamassutest.CompareWithReference(t.Context(), comparison), lamassu.ErrUsage)
}

func TestCheckImplies(t *testing.T) {
	t.Parallel()

	random := newRandom(20261219)
	gate := newGate(t, testPolicy(t), lamassu.User{ID: int64(1)})

	for range 30 {
		// Some rows twice, each failure listed once
		rows := randomRows(random, 10)
		rows = append(rows, rows[:random.IntN(len(rows)+1)]...)
		check := lamassutest.ImpliesCheck{Policy: testPolicy(t), Gate: gate, Resource: "item", Rows: rows, From: "base", To: "base"}
		expectHolds(t, lamassutest.CheckImplies(t.Context(), check))

		failures := []string{}

		for _, row := range rows {
			failure := idOf(row) + " is allowed base but not full"
			if userAllows(row, "base") && !userAllows(row, "full") && !slices.Contains(failures, failure) {
				failures = append(failures, failure)
			}
		}

		check.To = "full"

		err := lamassutest.CheckImplies(t.Context(), check)
		if len(failures) == 0 {
			expectHolds(t, err)
		} else {
			expectFailures(t, err, "item.base doesn't imply item.full", failures)
		}
	}

	check := lamassutest.ImpliesCheck{Policy: testPolicy(t), Gate: gate, Resource: "item", Rows: nil, From: "base", To: "nope"}
	expectError(t, lamassutest.CheckImplies(t.Context(), check), lamassu.ErrUsage)

	check.To = "base"
	check.Policy = nil
	expectError(t, lamassutest.CheckImplies(t.Context(), check), lamassu.ErrUsage)

	check.Gate = nil
	expectError(t, lamassutest.CheckImplies(t.Context(), check), lamassu.ErrUsage)
}
