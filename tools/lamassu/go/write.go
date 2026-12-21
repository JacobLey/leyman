package lamassu

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// Writes (SPEC.md section 14): the gate decides a write and returns an approval; the app's applier writes exactly what
// was approved, and the gate checks it did. The gate never writes.

// WriteRequest is a write [Gate.Authorize] decides. A field left nil isn't given, and each op takes only its own:
//
//   - create: Row (every column), Views and Optional;
//   - an update (a named op): Key, Patch (the columns to change), Views and Optional;
//   - delete: Key;
//   - upsert: Row, OnConflict, Views and Optional.
//
// Views lists the views of the written row to return, each of which must allow it, and is required where the op takes
// it: an empty list returns no row. Giving a field the op doesn't take is a usage error, so none is silently ignored.
type WriteRequest struct {
	Op         string
	Row        map[string]any
	Key        map[string]any
	Patch      map[string]any
	Views      []string
	Optional   []string
	OnConflict *OnConflict
}

// given are the fields a request gives, by their JSON names.
func (r WriteRequest) given() map[string]bool {
	return map[string]bool{
		keyKey: r.Key != nil, "row": r.Row != nil, "patch": r.Patch != nil, keyViews: r.Views != nil,
		keyOptional: r.Optional != nil, "onConflict": r.OnConflict != nil,
	}
}

// OnConflict is the update an upsert makes when the row exists.
type OnConflict struct {
	Op    string
	Patch map[string]any
}

// WriteMode is what [Gate.AuthorizeMany] does when some rows are denied. It has no default, so the choice is always
// the caller's.
type WriteMode string

// The modes of [Gate.AuthorizeMany].
const (
	// WriteAllOrNothing approves every row or none: not found when any key has no row it can target, else forbidden
	// with every denied check.
	WriteAllOrNothing WriteMode = "all-or-nothing"
	// WritePermittedOnly approves the rows allowed, possibly none, and counts the others.
	WritePermittedOnly WriteMode = "permitted-only"
)

// WriteManyRequest is one op over many rows, which [Gate.AuthorizeMany] decides: Rows for creates, Keys and Patch for
// an update, Keys for deletes, as [WriteRequest] takes them. There is no upsert of many.
type WriteManyRequest struct {
	Op       string
	Rows     []map[string]any
	Keys     []map[string]any
	Patch    map[string]any
	Views    []string
	Optional []string
	Mode     WriteMode
}

// WriteOutcome is what a write decided.
type WriteOutcome string

// The outcomes of a write.
const (
	WriteApproved  WriteOutcome = "approved"
	WriteNotFound  WriteOutcome = "not-found"
	WriteForbidden WriteOutcome = "forbidden"
	WriteInvalid   WriteOutcome = "invalid"
)

// WriteVerdict is a check that denied a write: a [Verdict] with Op (create, delete or the update's name) and Check in
// place of the view. Check is target, the op's rule set (create, update or delete), group:<g>, transition:<g>,
// leave:<g>, enter:<g>, reference:<column>, after:<view> or view:<view>. A transition the table doesn't list is decided
// by no-transition.
type WriteVerdict struct {
	Resource  string         `json:"resource"`
	Key       map[string]any `json:"key"`
	Op        string         `json:"op"`
	Check     string         `json:"check"`
	Decision  Decision       `json:"decision"`
	DecidedBy DecidedBy      `json:"decidedBy"`
	Definite  bool           `json:"definite"`
	Tier      int            `json:"tier"`
	Rules     []RuleOutcome  `json:"rules"`
	Reasons   []string       `json:"reasons"`
}

// Approval is what the gate approved: the op (for an upsert, the one it took) and the key of each row it writes. It is
// tied to the gate that made it, which holds the rows it decided on, and only that gate's [Gate.Apply] takes it: a
// copy isn't one.
type Approval struct {
	Resource string           `json:"resource"`
	Op       string           `json:"op"`
	Kind     WriteKind        `json:"kind"`
	Keys     []map[string]any `json:"keys"`
}

// Authorized is what [Gate.Authorize] decided: an Approval, not found, forbidden with the Verdicts of every check that
// denied it, or invalid, naming the Column of the row or patch that can't be written.
type Authorized struct {
	Outcome  WriteOutcome
	Approval *Approval
	Verdicts []WriteVerdict
	Column   string
	Message  string
}

// AuthorizedMany is what [Gate.AuthorizeMany] decided: as [Authorized], with DeniedCount, the rows not found or
// forbidden, and for invalid the Index of the row at fault in Rows (nil for the patch).
type AuthorizedMany struct {
	Outcome     WriteOutcome
	Approval    *Approval
	Verdicts    []WriteVerdict
	Column      string
	Message     string
	DeniedCount int
	Index       *int
}

// MarshalJSON writes the outcome as SPEC.md section 14.3 does.
func (a Authorized) MarshalJSON() ([]byte, error) {
	return marshalOutcome(a.outcomeFields())
}

func (a Authorized) outcomeFields() map[string]any {
	out := map[string]any{"outcome": a.Outcome}

	switch a.Outcome {
	case WriteApproved:
		out["approval"] = a.Approval
	case WriteForbidden:
		out["verdicts"] = a.Verdicts
	case WriteInvalid:
		out["column"], out["message"] = a.Column, a.Message
	case WriteNotFound:
	}

	return out
}

// MarshalJSON writes the outcome as SPEC.md section 14.3 does.
func (a AuthorizedMany) MarshalJSON() ([]byte, error) {
	out := Authorized{
		Outcome: a.Outcome, Approval: a.Approval, Verdicts: a.Verdicts, Column: a.Column, Message: a.Message,
	}.outcomeFields()

	switch a.Outcome {
	case WriteApproved:
		out["deniedCount"] = a.DeniedCount
	case WriteInvalid:
		out["index"] = a.Index
	case WriteForbidden, WriteNotFound:
	}

	return marshalOutcome(out)
}

func marshalOutcome(out map[string]any) ([]byte, error) {
	data, err := json.Marshal(out)
	if err != nil {
		return nil, fmt.Errorf("lamassu: writing a write's outcome: %w", err)
	}

	return data, nil
}

// invalidValueError is a request's value that can't be written, returned as the invalid outcome.
type invalidValueError struct {
	column  string
	message string
	// index is the row of a batch at fault, nil for the patch or a single row.
	index *int
}

func (e *invalidValueError) Error() string {
	return "lamassu: " + e.column + " " + e.message
}

func invalidAt(index *int) func(column, message string) error {
	return func(column, message string) error {
		return &invalidValueError{column: column, message: message, index: index}
	}
}

// sameValue is whether two values rules read are the same: sets by their elements.
func sameValue(left, right any) bool {
	leftSet, isLeftSet := left.(valueSet)
	rightSet, isRightSet := right.(valueSet)

	if !isLeftSet || !isRightSet {
		// A nullable set column holds nil or a set: neither is the other
		return !isLeftSet && !isRightSet && left == right
	}

	if len(leftSet) != len(rightSet) {
		return false
	}

	for element := range leftSet {
		if _, ok := rightSet[element]; !ok {
			return false
		}
	}

	return true
}

func kindOf(op *compiledOp) WriteKind {
	if op.name == keyCreate || op.name == keyDelete {
		return WriteKind(op.name)
	}

	return WriteUpdate
}

// WriteKind is what a write does: create a row, update one, or delete one.
type WriteKind string

// The kinds of write.
const (
	WriteCreate WriteKind = keyCreate
	WriteUpdate WriteKind = keyUpdate
	WriteDelete WriteKind = keyDelete
)

// The ops every resource with writes has, besides its named update ops: a [WriteRequest]'s Op is one of these or an
// update op's name. An upsert's [Approval] names the op it took.
const (
	OpCreate = keyCreate
	OpDelete = keyDelete
	OpUpsert = keyUpsert
)

// writable is the resource a write names, as writes decide it: its tiers go on to the facts only write rules read.
func (g *Gate) writable(name string) (*compiledResource, *compiledWrites, error) {
	resource, err := g.resourceOf(name)
	if err != nil {
		return nil, nil, err
	}

	if resource.writes == nil {
		return nil, nil, usageError("%s declares no writes", resource.name)
	}

	writing := *resource
	writing.tiers = resource.writes.tiers

	return &writing, resource.writes, nil
}

func opOf(resource *compiledResource, writes *compiledWrites, name string) (*compiledOp, error) {
	found, ok := writes.ops[name]
	if !ok {
		names := slices.Clone(writes.opNames)
		if writes.scopedBy != "" {
			names = append(names, keyUpsert)
		}

		return nil, usageError("%s has no write op %q (it has %s)", resource.name, name, strings.Join(names, ", "))
	}

	return found, nil
}

// onlyFields checks a request gives only the fields its op takes, naming the first other in code-unit order.
func onlyFields(op string, given map[string]bool, fields ...string) error {
	for _, field := range sortedKeys(given) {
		if given[field] && !slices.Contains(fields, field) {
			slices.SortFunc(fields, byCodeUnit)

			return usageError("a %s request takes %s, not %q", op, strings.Join(fields, ", "), field)
		}
	}

	return nil
}

// resultViews are the views a caller asks to get back: each of views must allow the written row, possibly none (then
// no row is returned), and optional ones are reported as granted or not.
func resultViews(resource *compiledResource, views, optional []string) ([]*compiledView, []*compiledView, error) {
	if views == nil {
		return nil, nil, usageError("a write needs Views: the views of the written row to get back, empty for none")
	}

	if len(views) == 0 && len(optional) > 0 {
		return nil, nil, usageError("optional views need a required view: with none, no row is returned")
	}

	if len(views) == 0 {
		return []*compiledView{}, []*compiledView{}, nil
	}

	return viewRequest(resource, Views{Required: views, Optional: optional})
}

// newRow checks a new row: every column, each of its type, and nothing else.
func newRow(resource *compiledResource, row map[string]any, index *int) (*prepared, error) {
	if row == nil {
		return nil, usageError("a new row must be an object, not nil")
	}

	invalid := invalidAt(index)

	prepared, err := prepare(resource.all, row, func(column, message string) error {
		if _, ok := row[column]; !ok {
			message = "is missing: a new row holds every column"
		}

		return invalid(column, message)
	})
	if err != nil {
		return nil, err
	}

	for _, column := range sortedKeys(row) {
		if _, ok := resource.columns[column]; !ok {
			return nil, invalid(column, "isn't a column of "+resource.name)
		}
	}

	return prepared, nil
}

// checkPatch checks each column of a patch is one the op writes, with a value of its type, in code-unit order.
func checkPatch(resource *compiledResource, writeOp *compiledOp, patch map[string]any) (map[string]any, error) {
	if patch == nil {
		return nil, usageError("an update needs Patch: the columns to change")
	}

	invalid := invalidAt(nil)
	checked := map[string]any{}

	for _, column := range sortedKeys(patch) {
		typ, ok := resource.columns[column]
		if !ok {
			return nil, invalid(column, "isn't a column of "+resource.name)
		}

		if !slices.Contains(writeOp.columns, column) {
			return nil, invalid(column, fmt.Sprintf("isn't one %s writes (%s)", writeOp.id, strings.Join(writeOp.columns, ", ")))
		}

		read, message := checkValue(typ, patch[column], true)
		if message != "" {
			return nil, invalid(column, message)
		}

		checked[column] = read.raw
	}

	return checked, nil
}

// merged is the row an update leaves: the row as it is with the patch's columns set, every value checked already. It
// shares the values of the columns the patch leaves as they are with the row as it is, since neither is ever changed.
func merged(resource *compiledResource, before *prepared, patch map[string]any) *prepared {
	count := len(before.values)
	both := make([]any, count+count)
	copy(both, before.values)
	copy(both[count:], before.snapshot)

	after := &prepared{layout: before.layout, values: both[:count:count], snapshot: both[count:], keyID: "", after: nil}

	for column, value := range patch {
		position := before.layout.position(column)
		read, _ := checkValue(resource.columns[column], value, true)
		after.values[position], after.snapshot[position] = read.value, read.raw
	}

	after.keyID = idOf(after.keyValues())

	return after
}

// loadWriteRows loads the rows of keys (memoized), checking every column of each, nil for a key with no row.
func (g *Gate) loadWriteRows(ctx context.Context, resource *compiledResource, keys []*prepared) ([]*prepared, error) {
	refs := make([]keyRef, len(keys))
	for index, key := range keys {
		refs[index] = keyRef{id: key.keyID, values: key.keyValues()}
	}

	loaded, err := g.loadRows(ctx, resource, refs)
	if err != nil {
		return nil, err
	}

	out := make([]*prepared, len(keys))

	for index, key := range keys {
		row := loaded[key.keyID]
		if row == nil {
			continue
		}

		if out[index], err = prepare(resource.all, row, loaderFailure(resource.name)); err != nil {
			return nil, err
		}
	}

	return out, nil
}

// evaluated runs a write's evaluation, playing the rules a write plays, and audits its code rules however it ends: a
// sink's error then wins. A write approves only once its evaluation is audited.
func (g *Gate) evaluated(ctx context.Context, decide func(current *call) error) error {
	play := g.checked.play
	if play == playBoundary {
		// A service writing about its subject plays the subject's allow rules (SPEC.md section 14.2)
		play = playAllow
	}

	current := &call{play: play, code: nil}
	err := decide(current)

	if flushErr := g.flush(ctx, current); flushErr != nil {
		return flushErr
	}

	return err
}

// Authorize decides one write (SPEC.md section 14.3). A request that isn't valid is a usage error, except that a row
// or patch that can't be written is the invalid outcome. An update or delete loads the row by key through the
// resource's Load; a row the target view denies is not found, as a key with no row is.
func (g *Gate) Authorize(ctx context.Context, resource string, request WriteRequest) (Authorized, error) {
	compiled, writes, err := g.writable(resource)
	if err != nil {
		return Authorized{}, err
	}

	var decided Authorized

	if request.Op == keyUpsert {
		decided, err = g.upsert(ctx, compiled, writes, request)
	} else {
		decided, err = g.authorizeOne(ctx, compiled, writes, request)
	}

	var invalid *invalidValueError
	if errors.As(err, &invalid) {
		return Authorized{
			Outcome: WriteInvalid, Approval: nil, Verdicts: nil, Column: invalid.column, Message: invalid.message,
		}, nil
	}

	return decided, err
}

func (g *Gate) authorizeOne(ctx context.Context, resource *compiledResource, writes *compiledWrites,
	request WriteRequest,
) (Authorized, error) {
	parsed, err := parseWrite(resource, writes, writeFields{
		op: request.Op, rows: nil, keys: nil, patch: request.Patch, views: request.Views, optional: request.Optional,
		given: request.given(), single: true, row: request.Row, key: request.Key,
	})
	if err != nil {
		return Authorized{}, err
	}

	var decided []rowDecision

	if err := g.evaluated(ctx, func(current *call) error {
		var err error

		decided, err = g.decideParsed(ctx, current, resource, writes, parsed)

		return err
	}); err != nil {
		return Authorized{}, err
	}

	return g.outcomeOf(resource, parsed.op, decided[0]), nil
}

// AuthorizeMany decides one op over many rows (SPEC.md section 14.3), as the mode says: all or nothing, or only the
// rows permitted. A key or new row's key given twice is a usage error.
func (g *Gate) AuthorizeMany(ctx context.Context, resource string, request WriteManyRequest) (AuthorizedMany, error) {
	compiled, writes, err := g.writable(resource)
	if err != nil {
		return AuthorizedMany{}, err
	}

	if request.Mode != WriteAllOrNothing && request.Mode != WritePermittedOnly {
		return AuthorizedMany{}, usageError("AuthorizeMany needs Mode: %q or %q", WriteAllOrNothing, WritePermittedOnly)
	}

	decided, err := g.authorizeMany(ctx, compiled, writes, request)

	var invalid *invalidValueError
	if errors.As(err, &invalid) {
		return AuthorizedMany{
			Outcome: WriteInvalid, Approval: nil, Verdicts: nil, Column: invalid.column, Message: invalid.message,
			DeniedCount: 0, Index: invalid.index,
		}, nil
	}

	return decided, err
}

func (g *Gate) authorizeMany(ctx context.Context, resource *compiledResource, writes *compiledWrites,
	request WriteManyRequest,
) (AuthorizedMany, error) {
	parsed, err := parseWrite(resource, writes, writeFields{
		op: request.Op, rows: request.Rows, keys: request.Keys, patch: request.Patch, views: request.Views,
		optional: request.Optional, given: request.given(), single: false, row: nil, key: nil,
	})
	if err != nil {
		return AuthorizedMany{}, err
	}

	var decided []rowDecision

	if err := g.evaluated(ctx, func(current *call) error {
		var err error

		decided, err = g.decideParsed(ctx, current, resource, writes, parsed)

		return err
	}); err != nil {
		return AuthorizedMany{}, err
	}

	return g.manyOutcome(resource, parsed.op, decided, request.Mode), nil
}

func (g *Gate) manyOutcome(resource *compiledResource, writeOp *compiledOp, decided []rowDecision,
	mode WriteMode,
) AuthorizedMany {
	out := AuthorizedMany{
		Outcome: WriteNotFound, Approval: nil, Verdicts: nil, Column: "", Message: "", DeniedCount: 0, Index: nil,
	}
	permitted := []*writeEntry{}
	denied := []WriteVerdict{}
	isMissing := false

	for _, row := range decided {
		isMissing = isMissing || !row.found
		denied = append(denied, row.denied...)

		if row.found && len(row.denied) == 0 {
			permitted = append(permitted, row.entry)
		}
	}

	if mode == WriteAllOrNothing && isMissing {
		return out
	}

	if mode == WriteAllOrNothing && len(denied) > 0 {
		out.Outcome, out.Verdicts = WriteForbidden, denied

		return out
	}

	out.Outcome, out.DeniedCount = WriteApproved, len(decided)-len(permitted)
	out.Approval = g.approve(resource, writeOp, true, permitted)

	return out
}

// given are the fields a request gives, by their JSON names.
func (r WriteManyRequest) given() map[string]bool {
	return map[string]bool{
		"keys": r.Keys != nil, "rows": r.Rows != nil, "patch": r.Patch != nil, keyViews: r.Views != nil,
		keyOptional: r.Optional != nil, "mode": true,
	}
}

// writeFields are a request's fields, of either call.
type writeFields struct {
	op       string
	row      map[string]any
	key      map[string]any
	rows     []map[string]any
	keys     []map[string]any
	patch    map[string]any
	views    []string
	optional []string
	given    map[string]bool
	single   bool
}

// parsedWrite is a request, checked: its op, the rows it writes (new rows, or keys), an update's patch, and the views
// returned.
type parsedWrite struct {
	op       *compiledOp
	kind     WriteKind
	targets  []*prepared
	patch    map[string]any
	required []*compiledView
	optional []*compiledView
}

// parseWrite checks a request of Authorize (one row) or AuthorizeMany (rows or keys): its op, its fields, its views,
// its rows or keys, then an update's patch.
func parseWrite(resource *compiledResource, writes *compiledWrites, request writeFields) (*parsedWrite, error) {
	writeOp, err := opOf(resource, writes, request.op)
	if err != nil {
		return nil, err
	}

	parsed := &parsedWrite{
		op: writeOp, kind: kindOf(writeOp), targets: nil, patch: nil, required: []*compiledView{}, optional: []*compiledView{},
	}

	if err := onlyFields(writeOp.name, request.given, parsed.fields(request.single)...); err != nil {
		return nil, err
	}

	if parsed.kind != keyDelete {
		if parsed.required, parsed.optional, err = resultViews(resource, request.views, request.optional); err != nil {
			return nil, err
		}
	}

	if parsed.targets, err = parsed.checkTargets(resource, request); err != nil {
		return nil, err
	}

	if parsed.kind == keyUpdate {
		parsed.patch, err = checkPatch(resource, writeOp, request.patch)
	}

	return parsed, err
}

// fields are those a request of the op takes.
func (p *parsedWrite) fields(single bool) []string {
	subject := map[bool]string{true: "row", false: keyKey}[p.kind == keyCreate]
	fields := []string{"op"}

	if !single {
		fields = append(fields, "mode")
		subject += "s"
	}

	fields = append(fields, subject)

	if p.kind != keyDelete {
		fields = append(fields, keyViews, keyOptional)
	}

	if p.kind == keyUpdate {
		fields = append(fields, "patch")
	}

	return fields
}

// checkTargets checks the new rows or keys a request writes, then that none is given twice.
func (p *parsedWrite) checkTargets(resource *compiledResource, request writeFields) ([]*prepared, error) {
	given, err := p.givenTargets(request)
	if err != nil {
		return nil, err
	}

	targets := make([]*prepared, len(given))
	for index, value := range given {
		if targets[index], err = p.checkTarget(resource, value, index, request.single); err != nil {
			return nil, err
		}
	}

	seen := make(map[string]bool, len(targets))

	for _, target := range targets {
		if seen[target.keyID] {
			return nil, usageError("the key %s is written twice", jsonText(target.key()))
		}

		seen[target.keyID] = true
	}

	return targets, nil
}

// givenTargets are the new rows (a create's) or keys a request gives.
func (p *parsedWrite) givenTargets(request writeFields) ([]map[string]any, error) {
	given, single, name := request.keys, request.key, "Keys"
	if p.kind == keyCreate {
		given, single, name = request.rows, request.row, "Rows"
	}

	if request.single {
		return []map[string]any{single}, nil
	}

	if given == nil {
		return nil, usageError("%s must be a list", name)
	}

	return given, nil
}

// checkTarget checks a new row, or a key. An invalid new row of a batch names its index.
func (p *parsedWrite) checkTarget(resource *compiledResource, value map[string]any, index int, single bool) (
	*prepared, error,
) {
	if p.kind != keyCreate {
		return checkReadKey(resource, value)
	}

	if single {
		return newRow(resource, value, nil)
	}

	return newRow(resource, value, &index)
}

// decideParsed loads the rows a checked request updates or deletes, then decides every row.
func (g *Gate) decideParsed(ctx context.Context, current *call, resource *compiledResource, writes *compiledWrites,
	parsed *parsedWrite,
) ([]rowDecision, error) {
	befores := make([]*prepared, len(parsed.targets))

	if parsed.kind != keyCreate {
		var err error
		if befores, err = g.loadWriteRows(ctx, resource, parsed.targets); err != nil {
			return nil, err
		}
	}

	planner := &planner{resource: resource, writes: writes, required: parsed.required, optional: parsed.optional}
	rows := make([]writeRow, len(parsed.targets))

	for index, target := range parsed.targets {
		rows[index] = writeRow{key: target.keyValues(), before: befores[index], plan: func(before *prepared) *writePlan {
			switch {
			case parsed.kind == keyCreate:
				return planner.create(target)
			case before == nil:
				return nil
			case parsed.kind == keyDelete:
				return planner.remove(before)
			default:
				return planner.update(parsed.op, before, merged(resource, before, parsed.patch))
			}
		}}
	}

	var patch map[string]any
	if parsed.kind == keyUpdate {
		patch = parsed.patch
	}

	return g.decideRows(ctx, current, planner, parsed.op, rows, patch)
}

// upsert decides an upsert: the reference of the key column it is scoped by first, since whether the row exists is
// told only to a writer it allows; then a create when there is no row, or the update OnConflict names.
func (g *Gate) upsert(ctx context.Context, resource *compiledResource, writes *compiledWrites,
	request WriteRequest,
) (Authorized, error) {
	checked, err := checkUpsertRequest(resource, writes, request)
	if err != nil {
		return Authorized{}, err
	}

	var (
		writeOp *compiledOp
		decided rowDecision
	)

	if err := g.evaluated(ctx, func(current *call) error {
		var err error

		writeOp, decided, err = g.decideUpsert(ctx, current, checked)

		return err
	}); err != nil {
		return Authorized{}, err
	}

	return g.outcomeOf(resource, writeOp, decided), nil
}

// decideUpsert decides an upsert's reference, then its create or update. A row whose target view denies it is
// forbidden, not hidden: the reference allowed asking whether it exists.
func (g *Gate) decideUpsert(ctx context.Context, current *call, checked *checkedUpsert) (
	*compiledOp, rowDecision, error,
) {
	resource, row := checked.planner.resource, checked.row
	scope := ruleStep(resource, checked.create, "reference:"+checked.planner.writes.scopedBy, row,
		checked.planner.writes.scoped)

	scoped, err := g.decidePlans(ctx, current, resource, checked.create, []*writePlan{{
		steps: []writeStep{scope}, optional: nil, after: nil,
	}})
	if err != nil || len(scoped[0].denied) > 0 {
		return checked.create, rowDecision{found: err == nil, target: nil, denied: deniedOf(scoped), entry: nil}, err
	}

	befores, err := g.loadWriteRows(ctx, resource, []*prepared{row})
	if err != nil {
		return nil, rowDecision{}, err
	}

	writeOp, patch := checked.create, map[string]any(nil)
	if befores[0] != nil {
		writeOp, patch = checked.update, checked.patch
	}

	decided, err := g.decideRows(ctx, current, checked.planner, writeOp, []writeRow{{
		key: row.keyValues(), before: befores[0], plan: func(found *prepared) *writePlan {
			if found == nil {
				return checked.planner.create(row)
			}

			return checked.planner.update(checked.update, found, merged(resource, found, checked.patch))
		},
	}}, patch)
	if err != nil {
		return nil, rowDecision{}, err
	}

	if target := decided[0].target; target != nil {
		return writeOp, rowDecision{found: true, target: nil, denied: []WriteVerdict{*target}, entry: nil}, nil
	}

	return writeOp, decided[0], nil
}

func deniedOf(scoped []decidedPlan) []WriteVerdict {
	if scoped == nil {
		return nil
	}

	return scoped[0].denied
}

func checkUpsertRequest(resource *compiledResource, writes *compiledWrites, request WriteRequest) (
	*checkedUpsert, error,
) {
	if writes.scopedBy == "" {
		return nil, usageError("%s has no upsert (writes.upsert)", resource.name)
	}

	if err := onlyFields(keyUpsert, request.given(), "onConflict", "op", keyOptional, "row", keyViews); err != nil {
		return nil, err
	}

	if request.OnConflict == nil {
		return nil, usageError("an upsert needs OnConflict: the update to make when the row exists")
	}

	update, err := opOf(resource, writes, request.OnConflict.Op)
	if err != nil {
		return nil, err
	}

	if kindOf(update) != keyUpdate {
		return nil, usageError("OnConflict.Op must be an update of %s, not %s", resource.name, update.name)
	}

	required, optional, err := resultViews(resource, request.Views, request.Optional)
	if err != nil {
		return nil, err
	}

	row, err := newRow(resource, request.Row, nil)
	if err != nil {
		return nil, err
	}

	patch, err := checkPatch(resource, update, request.OnConflict.Patch)
	if err != nil {
		return nil, err
	}

	return &checkedUpsert{
		create: writes.ops[keyCreate], update: update, row: row, patch: patch,
		planner: &planner{resource: resource, writes: writes, required: required, optional: optional},
	}, nil
}

// checkedUpsert is an upsert's request, checked: the new row, and the update to make when it exists.
type checkedUpsert struct {
	create  *compiledOp
	update  *compiledOp
	row     *prepared
	patch   map[string]any
	planner *planner
}

func forbidden(verdicts []WriteVerdict) Authorized {
	return Authorized{Outcome: WriteForbidden, Approval: nil, Verdicts: verdicts, Column: "", Message: ""}
}

func (g *Gate) outcomeOf(resource *compiledResource, writeOp *compiledOp, decided rowDecision) Authorized {
	if !decided.found {
		return Authorized{Outcome: WriteNotFound, Approval: nil, Verdicts: nil, Column: "", Message: ""}
	}

	if len(decided.denied) > 0 {
		return forbidden(decided.denied)
	}

	return Authorized{
		Outcome: WriteApproved, Approval: g.approve(resource, writeOp, false, []*writeEntry{decided.entry}), Verdicts: nil,
		Column: "", Message: "",
	}
}

// approve records an approval, with the rows it decided on.
func (g *Gate) approve(resource *compiledResource, writeOp *compiledOp, isMany bool, entries []*writeEntry) *Approval {
	keys := make([]map[string]any, len(entries))
	for index, entry := range entries {
		// The caller's keys, in maps of their own, so a change it makes to one reaches nothing the gate applies
		keys[index] = keyMap(resource.key, entry.key)
	}

	approval := &Approval{Resource: resource.name, Op: writeOp.name, Kind: kindOf(writeOp), Keys: keys}

	g.memo.mu.Lock()
	defer g.memo.mu.Unlock()

	g.memo.approvals[approval] = &heldWrite{resource: resource, op: writeOp, isMany: isMany, entries: entries}

	return approval
}
