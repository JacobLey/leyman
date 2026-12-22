package lamassu

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
)

// Applying an approved write, and raw writes (SPEC.md section 14.3).

// ApplierInput is what an applier is asked to write: one entry per row approved, in order.
type ApplierInput struct {
	Kind     WriteKind
	Resource string
	Op       string
	Rows     []ApplierRow
}

// ApplierRow is one row to write. Row is a new row with every column (create); Set holds only the columns an update
// changes; Before is the row as the gate decided on it, with every column (update and delete), for a write
// conditioned on it (`UPDATE ... WHERE` the row is still as decided). Each holds the values as handed in or loaded,
// in maps and slices of its own: changing them changes nothing the gate or its caller holds.
type ApplierRow struct {
	Key    map[string]any
	Row    map[string]any
	Set    map[string]any
	Before map[string]any
}

// MarshalJSON writes the input as SPEC.md section 14.3 does: each row with its kind's fields.
func (a ApplierInput) MarshalJSON() ([]byte, error) {
	rows := make([]map[string]any, len(a.Rows))

	for index, row := range a.Rows {
		rows[index] = map[string]any{keyKey: row.Key}

		switch a.Kind {
		case WriteCreate:
			rows[index]["row"] = row.Row
		case WriteDelete:
			rows[index]["before"] = row.Before
		case WriteUpdate:
			rows[index]["set"], rows[index]["before"] = row.Set, row.Before
		}
	}

	data, err := json.Marshal(map[string]any{"kind": a.Kind, "resource": a.Resource, "op": a.Op, "rows": rows})
	if err != nil {
		return nil, fmt.Errorf("lamassu: writing an applier's input: %w", err)
	}

	return data, nil
}

// cloneRow copies a row the gate holds, and each set's slice, so an applier shares no memory with the gate or with the
// rows its caller handed in.
func cloneRow(row map[string]any) map[string]any {
	if row == nil {
		return nil
	}

	out := make(map[string]any, len(row))
	for column, value := range row {
		out[column] = cloneValue(value)
	}

	return out
}

// cloneValue copies a set's slice, keeping its slice type, and returns any other value as it is.
func cloneValue(value any) any {
	if list := reflect.ValueOf(value); list.Kind() == reflect.Slice {
		copied := reflect.MakeSlice(list.Type(), list.Len(), list.Len())
		reflect.Copy(copied, list)

		return copied.Interface()
	}

	return value
}

// cloneColumns is every column of a row the gate holds, in a map of its own with each set's slice copied, as cloneRow
// copies one.
func cloneColumns(row *prepared) map[string]any {
	out := make(map[string]any, len(row.layout.columns))
	for position, column := range row.layout.columns {
		out[column] = cloneValue(row.snapshot[position])
	}

	return out
}

// Applier is the app's write: it writes the rows and returns each as written (a delete, as it was), or nil for a row
// it found changed or gone and didn't write, in order. What it returns is checked, never trusted. An error fails
// [Gate.Apply] unchanged.
type Applier func(ctx context.Context, write ApplierInput) ([]map[string]any, error)

// AppliedOutcome is what [Gate.Apply] did.
type AppliedOutcome string

// The outcomes of [Gate.Apply].
const (
	AppliedOK       AppliedOutcome = "ok"
	AppliedConflict AppliedOutcome = "conflict"
)

// Applied is what [Gate.Apply] did: ok, or conflict when the applier found a row changed or gone. After holds, for
// ok, each row written as a read returns it, with the views asked for (nil when none was, and for a delete), one per
// row approved: an approval of [Gate.Authorize] has one. The rows come from what the gate decided on, never from the
// applier.
type Applied struct {
	Outcome AppliedOutcome
	After   []map[string]any
	many    bool
}

// MarshalJSON writes the outcome as SPEC.md section 14.3 does: after is one row for an approval of [Gate.Authorize],
// and a list for one of [Gate.AuthorizeMany].
func (a Applied) MarshalJSON() ([]byte, error) {
	out := map[string]any{"outcome": a.Outcome}

	if a.Outcome == AppliedOK {
		out["after"] = a.After
		if !a.many && len(a.After) > 0 {
			out["after"] = a.After[0]
		}
	}

	return marshalOutcome(out)
}

// AuditRawWrite is written on each [UnsafeRawWrite], after the gate is spent and before it runs the write.
const AuditRawWrite AuditKind = "raw-write"

// spend marks the gate spent, failing when it already is: a write can change anything the gate memoized, so no call
// may decide on the memo after one (SPEC.md section 7.5).
func (g *Gate) spend() error {
	if !g.spent.CompareAndSwap(false, true) {
		return spentError()
	}

	return nil
}

func spentError() error {
	return usageError("the gate is spent: it applied a write, so create a new gate for whatever comes next")
}

// nilGateError is a call on a nil *Gate, which is an error rather than a panic.
func nilGateError() error {
	return usageError("the gate is nil: create one with NewGate")
}

// ready fails for a nil gate, and once the gate is spent.
func (g *Gate) ready() error {
	if g == nil {
		return nilGateError()
	}

	if g.spent.Load() {
		return spentError()
	}

	return nil
}

// Apply hands the applier the rows an approval of this gate decided on, spending the gate, and checks what the
// applier reports writing: every column, in code-unit order, of each row it returns must be of its type and what the
// approval holds (else [KindApply]). It is a usage error for an approval this gate didn't make, a nil applier, or a
// spent gate, so an approval is applied at most once.
func (g *Gate) Apply(ctx context.Context, approval *Approval, applier Applier) (Applied, error) {
	if g == nil {
		return Applied{}, nilGateError()
	}

	g.memo.mu.Lock()
	held, ok := g.memo.approvals[approval]
	g.memo.mu.Unlock()

	if !ok {
		return Applied{}, usageError("Apply needs an approval this gate's Authorize or AuthorizeMany returned")
	}

	if applier == nil {
		return Applied{}, usageError("Apply needs an applier: a function that writes the rows and returns each as " +
			"written")
	}

	if err := g.spend(); err != nil {
		return Applied{}, err
	}

	input := ApplierInput{Kind: kindOf(held.op), Resource: held.resource.name, Op: held.op.name, Rows: nil}

	for _, entry := range held.entries {
		row := ApplierRow{Key: keyMap(held.resource.key, entry.key), Row: nil, Set: entry.setOf(), Before: nil}
		if entry.before != nil {
			row.Before = cloneColumns(entry.before)
		}

		if input.Kind == keyCreate {
			row.Row = cloneColumns(entry.after)
		}

		input.Rows = append(input.Rows, row)
	}

	written, err := applier(ctx, input)
	if err != nil {
		return Applied{}, err
	}

	return checkWritten(held, input.Kind, written)
}

func checkWritten(held *heldWrite, kind WriteKind, written []map[string]any) (Applied, error) {
	name := held.resource.name
	if len(written) != len(held.entries) {
		return Applied{}, applyError(name, "must return %d rows (or nils), one per row it was given, in order, not %d",
			len(held.entries), len(written))
	}

	columns := held.resource.all

	for index, entry := range held.entries {
		answer := written[index]
		if answer == nil {
			continue
		}

		where := fmt.Sprintf("row %d (%s)", index, jsonText(keyMap(held.resource.key, entry.key)))

		got, err := prepare(columns, answer, func(column, message string) error {
			return applyError(name, "%s: %s %s", where, column, message)
		})
		if err != nil {
			return Applied{}, err
		}

		expected := entry.after
		if kind == keyDelete {
			expected = entry.before
		}

		for _, column := range columns.columns {
			if !sameValue(got.value(column), expected.value(column)) {
				return Applied{}, applyError(name, "%s: %s isn't what the approval holds, so the write isn't the one "+
					"approved", where, column)
			}
		}
	}

	if slices.ContainsFunc(written, func(row map[string]any) bool { return row == nil }) {
		return Applied{Outcome: AppliedConflict, After: nil, many: held.isMany}, nil
	}

	after := make([]map[string]any, len(held.entries))
	for index, entry := range held.entries {
		after[index] = entry.output()
	}

	return Applied{Outcome: AppliedOK, After: after, many: held.isMany}, nil
}

// UnsafeRawWrite runs a write the gate doesn't decide, such as a migration: it spends the gate, writes a raw-write
// entry to the audit sink, and then runs write, returning what it returns. An unknown resource, a blank reason and a
// spent gate are each [KindUsage], checked in that order; if the sink fails, the call fails with its error and write
// isn't called.
//
//nolint:ireturn // It returns what the write returns
func UnsafeRawWrite[T any](ctx context.Context, gate *Gate, resource, reason string,
	write func(ctx context.Context) (T, error),
) (T, error) {
	var zero T

	if gate == nil {
		return zero, nilGateError()
	}

	compiled, err := gate.policy.resource(resource)
	if err != nil {
		return zero, err
	}

	if isBlank(reason) {
		return zero, usageError("UnsafeRawWrite needs a reason, which goes to the audit sink")
	}

	if write == nil {
		return zero, usageError("UnsafeRawWrite needs a write function, checked before the gate is spent")
	}

	if err := gate.spend(); err != nil {
		return zero, err
	}

	entry := gate.entry(AuditRawWrite)
	entry.Resource, entry.Reason = compiled.name, reason

	if err := gate.audit(ctx, entry); err != nil {
		return zero, err
	}

	return write(ctx)
}
