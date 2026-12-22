package lamassutest_test

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
	"github.com/JacobLey/leyman/tools/lamassu/go/lamassutest"
)

func fixedRows() []map[string]any {
	rows := make([]map[string]any, 4)
	for index := range rows {
		id := int64(index + 1)
		rows[index] = map[string]any{"id": id, "kind": map[bool]string{true: "a", false: "b"}[id < 3], "ownerId": nil}

		if id%2 == 0 {
			rows[index]["ownerId"] = int64(1)
		}
	}

	return rows
}

func TestAccessReportWritesWhoCanSeeWhat(t *testing.T) {
	t.Parallel()

	options := lamassutest.AccessReportOptions{
		Policy: testPolicy(t), GateOptions: gateOptions(), Resource: "item", Views: []string{"base", "full"},
		Rows: fixedRows(),
		Principals: []lamassutest.LabeledPrincipal{
			{Label: "user", Principal: lamassu.User{ID: int64(1)}},
			{
				Label:     "service | about 1",
				Principal: lamassu.Service{Name: "mailer", About: int64(1), Scope: []string{"item.base"}},
			},
		},
	}

	table, err := lamassutest.AccessReport(t.Context(), options)
	if err != nil {
		t.Fatal(err)
	}

	expected := strings.Join([]string{
		`| key | user | service \| about 1 |`,
		"| --- | --- | --- |",
		`| {"id":1} | base | base |`,
		`| {"id":2} | base, full | base |`,
		`| {"id":3} | - | - |`,
		`| {"id":4} | full | base |`,
	}, "\n")
	if table != expected {
		t.Fatalf("expected\n%s\ngot\n%s", expected, table)
	}

	parts, err := lamassutest.AccessReport(t.Context(), lamassutest.AccessReportOptions{
		Policy: testPolicy(t), GateOptions: gateOptions(), Resource: "part", Views: []string{"read"},
		Rows: []map[string]any{{"ws": 1, "id": 2, "ownerId": nil}, {"ws": 2, "id": 2, "ownerId": nil}},
		Principals: []lamassutest.LabeledPrincipal{
			{Label: "user", Principal: lamassu.User{ID: int64(1)}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	expected = strings.Join([]string{
		"| key | user |", "| --- | --- |", `| {"id":2,"ws":1} | read |`, `| {"id":2,"ws":2} | - |`,
	}, "\n")
	if parts != expected {
		t.Fatalf("expected\n%s\ngot\n%s", expected, parts)
	}
}

func TestAccessReportFollowsTheGate(t *testing.T) {
	t.Parallel()

	random := newRandom(20261221)
	policy := testPolicy(t)

	for range 30 {
		rows := randomRows(random, 8)
		about := int64(1 + random.IntN(2))
		options := lamassutest.AccessReportOptions{
			Policy: policy, GateOptions: gateOptions(), Resource: "item", Views: []string{"full", "base"}, Rows: rows,
			Principals: []lamassutest.LabeledPrincipal{
				{Label: "service", Principal: lamassu.Service{Name: "s", About: about, Scope: []string{"item.base"}}},
				{Label: "user", Principal: lamassu.User{ID: int64(1)}},
			},
		}

		table, err := lamassutest.AccessReport(t.Context(), options)
		if err != nil {
			t.Fatal(err)
		}

		lines := make([]string, 0, len(rows)+2)
		lines = append(lines, "| key | service | user |", "| --- | --- | --- |")

		for _, row := range rows {
			service := map[bool]string{true: "base", false: "-"}[boundaryAllows(row, "base", about)]
			granted := []string{}

			for _, view := range options.Views {
				if userAllows(row, view) {
					granted = append(granted, view)
				}
			}

			user := strings.Join(granted, ", ")
			if user == "" {
				user = "-"
			}

			lines = append(lines, "| "+idOf(row)+" | "+service+" | "+user+" |")
		}

		if expected := strings.Join(lines, "\n"); table != expected {
			t.Fatalf("expected\n%s\ngot\n%s", expected, table)
		}
	}
}

// TestAccessReportKeysATimestampInMilliseconds writes a timestamp key as the gate reads it, however it is handed in.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func TestAccessReportKeysATimestampInMilliseconds(t *testing.T) {
	t.Parallel()

	anyone := lamassu.Rule{Name: "anyone", Condition: lamassu.Constant(true)}

	policy, err := lamassu.DefinePolicy(lamassu.BuildPolicy(lamassu.PolicyInput{
		Subject: lamassu.TypeInteger,
		Resources: map[string]lamassu.ResourceInput{"event": {
			Key: []string{"at"}, Columns: map[string]lamassu.ValueType{"at": lamassu.TypeTimestamp},
			Views: map[string]lamassu.ViewInput{"all": {Columns: []string{"at"}, Allow: []lamassu.Rule{anyone}}},
		}},
	}), nil)
	if err != nil {
		t.Fatal(err)
	}

	table, err := lamassutest.AccessReport(t.Context(), lamassutest.AccessReportOptions{
		Policy: policy, GateOptions: gateOptions(), Resource: "event", Views: []string{"all"},
		Rows:       []map[string]any{{"at": time.UnixMilli(5)}, {"at": int64(6)}},
		Principals: []lamassutest.LabeledPrincipal{{Label: "user", Principal: lamassu.User{ID: int64(1)}}},
	})
	if err != nil {
		t.Fatal(err)
	}

	expected := "| key | user |\n| --- | --- |\n| {\"at\":5} | all |\n| {\"at\":6} | all |"
	if table != expected {
		t.Errorf("got\n%s\nwant\n%s", table, expected)
	}
}

func TestAccessReportRefusesWhatItCantUse(t *testing.T) {
	t.Parallel()

	user := lamassutest.LabeledPrincipal{Label: "user", Principal: lamassu.User{ID: int64(1)}}

	for label, change := range map[string]func(*lamassutest.AccessReportOptions){
		"a principal of the options": func(options *lamassutest.AccessReportOptions) {
			options.GateOptions.Principal = lamassu.User{ID: int64(1)}
		},
		"no principals": func(options *lamassutest.AccessReportOptions) { options.Principals = nil },
		"a label twice": func(options *lamassutest.AccessReportOptions) {
			options.Principals = []lamassutest.LabeledPrincipal{user, user}
		},
		"an invalid principal": func(options *lamassutest.AccessReportOptions) {
			options.Principals = []lamassutest.LabeledPrincipal{{Label: "x", Principal: lamassu.User{ID: "x"}}}
		},
		"no views":            func(options *lamassutest.AccessReportOptions) { options.Views = nil },
		"no policy":           func(options *lamassutest.AccessReportOptions) { options.Policy = nil },
		"an unknown resource": func(options *lamassutest.AccessReportOptions) { options.Resource = "nope" },
	} {
		t.Run(label, func(t *testing.T) {
			t.Parallel()

			options := lamassutest.AccessReportOptions{
				Policy: testPolicy(t), GateOptions: gateOptions(), Principals: []lamassutest.LabeledPrincipal{user},
				Resource: "item", Views: []string{"base"}, Rows: fixedRows(),
			}
			change(&options)

			table, err := lamassutest.AccessReport(t.Context(), options)
			if table != "" {
				t.Fatalf("expected no table, got %s", table)
			}

			expectError(t, err, lamassu.ErrUsage)
		})
	}
}

func TestCheckBoundaryCoversAllow(t *testing.T) {
	t.Parallel()

	random := newRandom(20261222)
	policy := testPolicy(t)

	for range 30 {
		rows := randomRows(random, 10)
		rows = append(rows, rows[:random.IntN(len(rows)+1)]...)
		subject := int64(1 + random.IntN(2))
		check := lamassutest.BoundaryCheck{
			Policy: policy, GateOptions: gateOptions(), Subject: subject, Resource: "item", View: "base", Rows: rows,
		}
		expectHolds(t, lamassutest.CheckBoundaryCoversAllow(t.Context(), check))

		failures := []string{}

		for _, row := range rows {
			failure := idOf(row) + " is allowed, and not boundary"
			if userAllows(row, "full") && !slices.Contains(failures, failure) {
				failures = append(failures, failure)
			}
		}

		check.View = "full"

		err := lamassutest.CheckBoundaryCoversAllow(t.Context(), check)
		if len(failures) == 0 {
			expectHolds(t, err)
		} else {
			expectFailures(t, err, "The boundary rules of item.full don't cover its allow rules for "+
				strconv.FormatInt(subject, 10), failures)
		}
	}

	check := lamassutest.BoundaryCheck{
		Policy: policy, GateOptions: gateOptions(), Subject: int64(1), Resource: "item", View: "base",
		Rows: []map[string]any{{"id": int64(1), "kind": "a"}},
	}
	// A row without a column the rules read
	expectError(t, lamassutest.CheckBoundaryCoversAllow(t.Context(), check), lamassu.ErrRow)

	// Only the service's gate loads what the boundary rules read
	check.View, check.Rows = "pinned", fixedRows()
	check.GateOptions.Sources = lamassu.Sources{Facts: nil, Resources: map[string]lamassu.ResourceSources{
		"item": {Load: nil, Facts: map[string]lamassu.RowFactLoader{
			"pinned": func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
				return nil, errTest
			},
		}},
	}}
	expectError(t, lamassutest.CheckBoundaryCoversAllow(t.Context(), check), errTest)

	check.Policy = nil
	expectError(t, lamassutest.CheckBoundaryCoversAllow(t.Context(), check), lamassu.ErrUsage)

	check.GateOptions.Principal = lamassu.User{ID: int64(1)}
	expectError(t, lamassutest.CheckBoundaryCoversAllow(t.Context(), check), lamassu.ErrUsage)
}
