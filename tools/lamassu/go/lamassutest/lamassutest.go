// Package lamassutest is lamassu's test kit: checks that hold an application's own code (candidate fetchers, exact
// count functions, relational fact loaders, a reference model of who sees what) to the gate's decisions, a report of
// who can see what, and loaders over a world held in memory.
//
// It works under any test runner. Each check returns nil when it holds and a [*CheckError] listing every failure it
// found when it doesn't, so a Go test, a Ginkgo spec or a plain program reports it the same way. An argument the kit
// can't use is an [*lamassu.Error] of kind [lamassu.KindUsage], as the gate reports its own, and an error of the code
// under test (a fetcher's, a loader's) or of the gate comes back wrapped, for [errors.Is] and [errors.As].
//
// The checks identify a row by its key, the columns [lamassu.Policy.KeyColumns] names, written as JSON with its
// columns in name order (so `{"id":1}`), a time.Time as its milliseconds as the gate reads it. They take the gate's
// decisions from [lamassu.Gate.Explain], which decides each row and view as [lamassu.Gate.Filter] does.
package lamassutest

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// CheckError is a check that found the code under test wrong. Failures say where, one line each, in a fixed order.
type CheckError struct {
	// Check says what was checked.
	Check string
	// Failures are every failure the check found.
	Failures []string
}

// Error writes the check, then each failure on its own indented line.
func (e *CheckError) Error() string {
	lines := make([]string, 0, len(e.Failures)+1)
	lines = append(lines, e.Check+":")

	for _, failure := range e.Failures {
		lines = append(lines, "  "+failure)
	}

	return strings.Join(lines, "\n")
}

// report is nil when a check found nothing, else its [*CheckError].
func report(check string, failures []string) error {
	if len(failures) == 0 {
		return nil
	}

	return &CheckError{Check: check, Failures: failures}
}

// usage is an argument the kit can't use, reported as the gate reports its own.
func usage(format string, args ...any) error {
	return &lamassu.Error{
		Kind: lamassu.KindUsage, Path: "", Message: fmt.Sprintf(format, args...), Verdicts: nil, Cause: nil,
	}
}

// decisionAllow is the decision of an allowed verdict (SPEC.md section 8).
const decisionAllow = "allow"

// decided is a row as the gate decided it: its key, and whether each view asked for was allowed, in order.
type decided struct {
	key     map[string]any
	id      string
	allowed []bool
}

// all reports whether every view was allowed: whether [lamassu.Gate.Filter] returns the row.
func (d decided) all() bool {
	return !slices.Contains(d.allowed, false)
}

// decide explains rows for the views (each decided on its own, as one required view of a filter) and returns each
// row's decisions, in row order, with its key cut to the key columns (none where a check reads no ids).
func decide(ctx context.Context, gate *lamassu.Gate, resource string, key []string, rows []map[string]any,
	views []string,
) ([]decided, error) {
	verdicts, err := gate.Explain(ctx, resource, rows, lamassu.Views{Required: views, Optional: nil})
	if err != nil {
		return nil, fmt.Errorf("lamassutest: deciding the rows of %s: %w", resource, err)
	}

	out := make([]decided, len(rows))

	for index, row := range rows {
		allowed := make([]bool, len(views))

		for view, verdict := range verdicts[index*len(views) : (index+1)*len(views)] {
			allowed[view] = verdict.Decision == decisionAllow
		}

		cut := keyOf(row, key)
		out[index] = decided{key: cut, id: textOf(cut), allowed: allowed}
	}

	return out, nil
}

// keyColumns are the key columns of a check's resource, which it identifies rows by.
func keyColumns(policy *lamassu.Policy, check, resource string) ([]string, error) {
	if policy == nil {
		return nil, usage("%s needs a policy", check)
	}

	key, ok := policy.KeyColumns(resource)
	if !ok {
		return nil, usage("the policy has no resource %q", resource)
	}

	return key, nil
}

// keyOf cuts a row or key to the key columns, a time.Time written as its milliseconds since the Unix epoch, as the
// gate reads a timestamp.
func keyOf(row map[string]any, columns []string) map[string]any {
	out := make(map[string]any, len(columns))

	for _, column := range columns {
		value := row[column]
		if at, ok := value.(time.Time); ok {
			value = at.UnixMilli()
		}

		out[column] = value
	}

	return out
}

// allowedIDs are the ids of the rows whose every view is allowed, each once, in row order.
func allowedIDs(rows []decided) []string {
	ids := []string{}

	for _, row := range rows {
		if row.all() && !slices.Contains(ids, row.id) {
			ids = append(ids, row.id)
		}
	}

	return ids
}

// jsonText writes a value as JSON, with object keys in name order and without escaping HTML characters, so two equal
// values (an int and an int64 of one number, say) write the same.
func jsonText(value any) (string, error) {
	var buffer bytes.Buffer

	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)

	if err := encoder.Encode(value); err != nil {
		return "", fmt.Errorf("lamassutest: writing %v as JSON: %w", value, err)
	}

	return strings.TrimSuffix(buffer.String(), "\n"), nil
}

// textOf writes a key or subject as JSON. The gate's keys and subjects are strings, int64s and booleans, which always
// write; a value that doesn't is written as Go prints it, which no JSON text equals.
func textOf(value any) string {
	text, err := jsonText(value)
	if err != nil {
		return fmt.Sprintf("%#v", value)
	}

	return text
}

// needGate refuses a check without a gate, which would otherwise panic on its first call.
func needGate(gate *lamassu.Gate, check string) error {
	if gate == nil {
		return usage("%s needs a gate", check)
	}

	return nil
}
