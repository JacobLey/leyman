package lamassu

import (
	"context"
	"slices"
)

// The read calls (SPEC.md sections 7.3 and 10). SPEC.md section 7.3 refuses a request field a call doesn't take; each
// call's request here is a Go type ([Views], [PageOptions], [CountOptions], a reason string), so no such field can
// be written, and the rule holds by construction.

// Views are the views a call decides: every one of Required is required (a row is returned only when all are allowed),
// and each of Optional is reported as granted or not.
type Views struct {
	Required []string
	Optional []string
}

// Grant is an optional view of a returned row: granted with the key and the view's columns, or not.
type Grant struct {
	Granted bool           `json:"granted"`
	Value   map[string]any `json:"value,omitempty"`
}

// FilterResult is what [Gate.Filter] returns: the visible rows, in order, and how many were dropped. A returned row
// has the key and every required view's columns as handed in, and under "views" a [Grant] per optional view.
type FilterResult struct {
	Visible     []map[string]any `json:"visible"`
	DeniedCount int              `json:"deniedCount"`
}

// ReadResult is what [Gate.Read] returns: a row that doesn't exist and one that is denied are both not found.
type ReadResult struct {
	Found bool           `json:"found"`
	Value map[string]any `json:"value,omitempty"`
}

// CopiesResult is what [Gate.FromCopies] returns, each in the order handed in: the rows allowed (as [Gate.Filter]
// returns them), the keys denied, and the keys to read again by key.
type CopiesResult struct {
	Allowed []map[string]any `json:"allowed"`
	Denied  []map[string]any `json:"denied"`
	Recheck []map[string]any `json:"recheck"`
}

// KeysMode is what [Gate.FromKeys] does with a denied row: drop it or fail the call. It has no default, so the choice
// is always the caller's.
type KeysMode string

// The modes of [Gate.FromKeys].
const (
	// KeysFilter drops denied rows, and keys with no row, as [Gate.Filter] does.
	KeysFilter KeysMode = "filter"
	// KeysRequire fails the call when a row is denied or a key has no row, as [Gate.Require] does.
	KeysRequire KeysMode = "require"
)

// resourceOf is the resource a call names. Every call starts here, so it also refuses every call of a spent gate.
func (g *Gate) resourceOf(name string) (*compiledResource, error) {
	if err := g.ready(); err != nil {
		return nil, err
	}

	return g.policy.resource(name)
}

func (p *Policy) resource(name string) (*compiledResource, error) {
	resource, ok := p.resources[name]
	if !ok {
		return nil, usageError("the policy has no resource %q", name)
	}

	return resource, nil
}

// viewRequest checks the views asked for: at least one required, each known, none twice.
func viewRequest(resource *compiledResource, request Views) ([]*compiledView, []*compiledView, error) {
	var required, optional []*compiledView

	if len(request.Required) == 0 {
		return nil, nil, usageError("views must name at least one required view: with none, every row would be " +
			"returned")
	}

	names := slices.Concat(request.Required, request.Optional)
	for index, name := range names {
		if slices.Index(names, name) != index {
			return nil, nil, usageError("view %q is asked for twice", name)
		}

		view, ok := resource.views[name]
		if !ok {
			return nil, nil, usageError("%s has no view %q", resource.name, name)
		}

		if index < len(request.Required) {
			required = append(required, view)
		} else {
			optional = append(optional, view)
		}
	}

	return required, optional, nil
}

// admission says, once every row of a call is prepared, which of them to decide, in order: an error fails the call
// before anything is decided. A nil admission decides every row.
type admission func(row *prepared) (bool, error)

// admitted are the rows an admission admits, in order: every row for none.
func admitted(rows []*prepared, admit admission) ([]*prepared, error) {
	if admit == nil {
		return rows, nil
	}

	out := make([]*prepared, 0, len(rows))

	for _, row := range rows {
		isAdmitted, err := admit(row)
		if err != nil {
			return nil, err
		}

		if isAdmitted {
			out = append(out, row)
		}
	}

	return out, nil
}

// rowReader prepares a call's rows in a layout, in order, failing at the first bad one.
type rowReader func(rowLayout *layout) ([]*prepared, error)

// rowsGiven reads rows handed in, as maps.
func rowsGiven(rows []map[string]any, fail failure) rowReader {
	return func(rowLayout *layout) ([]*prepared, error) {
		return prepareEach(rows, func(row map[string]any) (*prepared, error) { return prepare(rowLayout, row, fail) })
	}
}

// rowsLoaded reads rows a call loaded by key.
func rowsLoaded(rows []loadedRow) rowReader {
	return func(rowLayout *layout) ([]*prepared, error) {
		return prepareEach(rows, func(row loadedRow) (*prepared, error) { return prepareLoaded(rowLayout, row) })
	}
}

func prepareEach[T any](rows []T, read func(row T) (*prepared, error)) ([]*prepared, error) {
	out := make([]*prepared, len(rows))

	for index, row := range rows {
		var err error

		if out[index], err = read(row); err != nil {
			return nil, err
		}
	}

	return out, nil
}

// decide prepares a call's rows, decides each row it admits for each view, and reports the code rules that ran to the
// audit sink, also when the evaluation failed: a sink's error then wins. It returns the rows decided.
func (g *Gate) decide(ctx context.Context, resource *compiledResource, rows rowReader,
	views []*compiledView, evaluation mode, admit admission,
) ([]*prepared, []*unit, error) {
	columns := columnsFor(resource, views, evaluation)
	for _, view := range views {
		for _, column := range view.columns {
			columns.add(column)
		}
	}

	rowsRead, err := rows(newLayout(resource, columns.items))
	if err != nil {
		return nil, nil, err
	}

	// Every row is checked before any is admitted, so a bad row fails the call whatever the admission says
	rowsRead, err = admitted(rowsRead, admit)
	if err != nil {
		return nil, nil, err
	}

	pairs := make([]pair, 0, len(rowsRead)*len(views))
	for _, row := range rowsRead {
		for _, view := range views {
			pairs = append(pairs, pair{row: row, view: view})
		}
	}

	current := &call{play: g.checked.play, code: nil}

	var units []*unit

	err = g.audited(ctx, current, func() error {
		units, err = g.run(ctx, resource, pairs, evaluation, current, false)

		return err
	})
	if err != nil {
		return nil, nil, err
	}

	return rowsRead, units, nil
}

// output is the row a caller gets, from the views decided (required ones first) and whether each was allowed: the key
// and every required view's columns as fields, and each optional view as granted (with its columns) or not; nil when a
// required view was denied.
func output(row *prepared, views []*compiledView, allowed []bool, required int) map[string]any {
	out := map[string]any{}

	for index, view := range views[:required] {
		if !allowed[index] {
			return nil
		}

		for _, column := range view.columns {
			out[column] = valueAt(row.snapshot, row.layout.position(column))
		}
	}

	grants := map[string]Grant{}

	for index, view := range views[required:] {
		grant := Grant{Granted: allowed[required+index], Value: nil}
		if grant.Granted {
			grant.Value = row.pick(view.columns)
		}

		grants[view.name] = grant
	}

	out[keyViews] = grants

	return out
}

// allowedOf records, in allowed, whether each unit was allowed.
func allowedOf(mine []*unit, allowed []bool) []bool {
	for index, decided := range mine {
		allowed[index] = decided.decided.decision == DecisionAllow
	}

	return allowed
}

// gated is a call's rows decided for its views, row by row.
type gated struct {
	rows     []*prepared
	results  []map[string]any
	units    []*unit
	required int
	views    int
}

// gated decides the rows a call admits for its views, as decide does.
func (g *Gate) gated(ctx context.Context, resource *compiledResource, rows rowReader, request Views,
	admit admission,
) (gated, error) {
	required, optional, err := viewRequest(resource, request)
	if err != nil {
		return gated{}, err
	}

	views := slices.Concat(required, optional)

	read, units, err := g.decide(ctx, resource, rows, views, modeNormal, admit)
	if err != nil {
		return gated{}, err
	}

	results, allowed := make([]map[string]any, len(read)), make([]bool, len(views))
	for index, row := range read {
		results[index] = output(row, views, allowedOf(units[index*len(views):(index+1)*len(views)], allowed),
			len(required))
	}

	return gated{rows: read, results: results, units: units, required: len(required), views: len(views)}, nil
}

func visibleOf(results []map[string]any) []map[string]any {
	visible := []map[string]any{}

	for _, row := range results {
		if row != nil {
			visible = append(visible, row)
		}
	}

	return visible
}

// Filter returns the rows whose required views are all allowed, in order, and how many were dropped. A row must have,
// valid for their types, the key, the views' columns and the columns of their rules (else [KindRow]).
func (g *Gate) Filter(ctx context.Context, resource string, rows []map[string]any, views Views) (FilterResult,
	error,
) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return FilterResult{}, err
	}

	decided, err := g.gated(ctx, compiled, rowsGiven(rows, rowFailure(compiled.name)), views, nil)
	if err != nil {
		return FilterResult{}, err
	}

	visible := visibleOf(decided.results)

	return FilterResult{Visible: visible, DeniedCount: len(decided.results) - len(visible)}, nil
}

// deniedVerdicts are the verdicts of every denied required row and view, in row order then view order.
func (d *gated) deniedVerdicts() []Verdict {
	denied := []Verdict{}

	for index, decided := range d.units {
		if index%d.views < d.required && decided.decided.decision != DecisionAllow {
			denied = append(denied, decided.verdict())
		}
	}

	return denied
}

// Require returns every row, or fails with [KindDenied] carrying the verdict of every denied required row and view.
func (g *Gate) Require(ctx context.Context, resource string, rows []map[string]any, views Views) ([]map[string]any,
	error,
) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return nil, err
	}

	decided, err := g.gated(ctx, compiled, rowsGiven(rows, rowFailure(compiled.name)), views, nil)
	if err != nil {
		return nil, err
	}

	if denied := decided.deniedVerdicts(); len(denied) > 0 {
		return nil, deniedError(denied)
	}

	return decided.results, nil
}

// checkReadKey checks a key handed in: exactly the key columns, each of its type.
func checkReadKey(resource *compiledResource, key map[string]any) (*prepared, error) {
	for _, column := range sortedKeys(key) {
		if !slices.Contains(resource.key, column) {
			return nil, usageError("%s isn't a key column of %s", column, resource.name)
		}
	}

	return prepare(resource.keyOnly, key, keyFailure)
}

// Read loads a row by key through the resource's Load (memoized) and decides it. A row that doesn't exist and a row
// that is denied are both not found, so existence never leaks.
func (g *Gate) Read(ctx context.Context, resource string, key map[string]any, views Views) (ReadResult, error) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return ReadResult{}, err
	}

	if _, _, err := viewRequest(compiled, views); err != nil {
		return ReadResult{}, err
	}

	checked, err := checkReadKey(compiled, key)
	if err != nil {
		return ReadResult{}, err
	}

	loaded, err := g.loadRows(ctx, compiled, []keyRef{{id: checked.keyID, values: checked.keyValues()}})
	if err != nil {
		return ReadResult{}, err
	}

	row := loaded[checked.keyID]
	if row == nil {
		return ReadResult{Found: false, Value: nil}, nil
	}

	decided, err := g.gated(ctx, compiled, rowsLoaded([]loadedRow{row}), views, nil)
	if err != nil {
		return ReadResult{}, err
	}

	return ReadResult{Found: decided.results[0] != nil, Value: decided.results[0]}, nil
}

// Explain returns a verdict for every row and view, row by row, required views then optional ones (SPEC.md section
// 8): every rule in play is evaluated, also after the decision.
func (g *Gate) Explain(ctx context.Context, resource string, rows []map[string]any, views Views) ([]Verdict, error) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return nil, err
	}

	required, optional, err := viewRequest(compiled, views)
	if err != nil {
		return nil, err
	}

	_, units, err := g.decide(ctx, compiled, rowsGiven(rows, rowFailure(compiled.name)),
		slices.Concat(required, optional), modeExplain, nil)
	if err != nil {
		return nil, err
	}

	verdicts := make([]Verdict, len(units))
	for index, decided := range units {
		verdicts[index] = decided.verdict()
	}

	return verdicts, nil
}

// FromCopies decides from copies of rows that may be stale (SPEC.md section 10): only copy-safe rules are evaluated,
// and only their columns are read. A row is denied when a required view is, allowed when every required view is and
// no optional view needs a fresh row, and otherwise to be read again by key.
func (g *Gate) FromCopies(ctx context.Context, resource string, copies []map[string]any, views Views) (CopiesResult,
	error,
) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return CopiesResult{}, err
	}

	required, optional, err := viewRequest(compiled, views)
	if err != nil {
		return CopiesResult{}, err
	}

	all := slices.Concat(required, optional)

	rows, units, err := g.decide(ctx, compiled, rowsGiven(copies, rowFailure(compiled.name)), all, modeCopy, nil)
	if err != nil {
		return CopiesResult{}, err
	}

	out := CopiesResult{Allowed: []map[string]any{}, Denied: []map[string]any{}, Recheck: []map[string]any{}}
	allowed := make([]bool, len(all))

	for index, row := range rows {
		mine := units[index*len(all) : (index+1)*len(all)]
		isDecision := func(decision Decision) func(*unit) bool {
			return func(decided *unit) bool { return decided.decided.decision == decision }
		}

		switch {
		case slices.ContainsFunc(mine[:len(required)], isDecision(DecisionDeny)):
			out.Denied = append(out.Denied, row.key())
		case !slices.ContainsFunc(mine, isDecision(DecisionRecheck)):
			// No required view is denied or recheck, so every one is allowed
			out.Allowed = append(out.Allowed, output(row, all, allowedOf(mine, allowed), len(required)))
		default:
			// A required view, or an optional one, can't be decided from the copy
			out.Recheck = append(out.Recheck, row.key())
		}
	}

	return out, nil
}

// FromKeys loads rows by the keys of objects a query returned without the gate's say over what it selected (raw SQL,
// an ORM), reading only each object's key columns, since any other field may come from another row, and decides
// them. With [KeysFilter] it returns as [Gate.Filter] does, a key with no row counting as denied; with [KeysRequire]
// it returns every row in Visible, or fails with [KindDenied], a key with no row denied for each required view by
// `not-found`. Each key must be valid, and the gate must have the resource's Load (else [KindUsage]); a key handed in
// twice gives its row twice.
func (g *Gate) FromKeys(ctx context.Context, resource string, keys []map[string]any, views Views, mode KeysMode) (
	FilterResult, error,
) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return FilterResult{}, err
	}

	required, _, err := viewRequest(compiled, views)
	if err != nil {
		return FilterResult{}, err
	}

	if mode != KeysFilter && mode != KeysRequire {
		return FilterResult{}, usageError("FromKeys needs a mode: KeysFilter or KeysRequire, not %q", mode)
	}

	checked, loaded, err := g.loadKeys(ctx, compiled, keys)
	if err != nil {
		return FilterResult{}, err
	}

	decided, err := g.gated(ctx, compiled, rowsLoaded(foundRows(checked, loaded)), views, nil)
	if err != nil {
		return FilterResult{}, err
	}

	if mode == KeysFilter {
		visible := visibleOf(decided.results)

		return FilterResult{Visible: visible, DeniedCount: len(keys) - len(visible)}, nil
	}

	if denied := g.deniedByKeys(compiled, checked, loaded, required, decided); len(denied) > 0 {
		return FilterResult{}, deniedError(denied)
	}

	return FilterResult{Visible: decided.results, DeniedCount: 0}, nil
}

// loadKeys checks keys handed in, reading only their key columns, since anything else a query returned may belong to
// another row, and loads their rows.
func (g *Gate) loadKeys(ctx context.Context, resource *compiledResource, keys []map[string]any) ([]*prepared,
	map[string]loadedRow, error,
) {
	checked := make([]*prepared, len(keys))
	refs := make([]keyRef, len(keys))

	for index, key := range keys {
		read, err := prepare(resource.keyOnly, key, keyFailure)
		if err != nil {
			return nil, nil, err
		}

		checked[index] = read
		refs[index] = keyRef{id: read.keyID, values: read.keyValues()}
	}

	loaded, err := g.loadRows(ctx, resource, refs)

	return checked, loaded, err
}

// foundRows are the rows found for keys, in key order: a key handed in twice gives its row twice.
func foundRows(keys []*prepared, loaded map[string]loadedRow) []loadedRow {
	found := []loadedRow{}

	for _, key := range keys {
		if loaded[key.keyID] != nil {
			found = append(found, loaded[key.keyID])
		}
	}

	return found
}

// deniedByKeys are the verdicts of every denied required row and view of FromKeys, in key order, a key with no row
// denied for each required view by `not-found`.
func (g *Gate) deniedByKeys(resource *compiledResource, keys []*prepared, loaded map[string]loadedRow,
	required []*compiledView, decided gated,
) []Verdict {
	denied := []Verdict{}
	index := 0

	for _, key := range keys {
		if loaded[key.keyID] == nil {
			for _, view := range required {
				denied = append(denied, g.notFoundVerdict(resource, key.key(), view))
			}

			continue
		}

		for _, unitOfRow := range decided.units[index*decided.views : index*decided.views+decided.required] {
			if unitOfRow.decided.decision != DecisionAllow {
				denied = append(denied, unitOfRow.verdict())
			}
		}

		index++
	}

	return denied
}

// notFoundVerdict is the verdict of a key with no row: denied by nothing but its absence, with no rule evaluated.
func (g *Gate) notFoundVerdict(resource *compiledResource, key map[string]any, view *compiledView) Verdict {
	deny, allow := view.deny, view.inPlay(g.checked.play)
	states := make([]ruleState, 0, len(deny)+len(allow))

	return verdictOf(resource.name, key, view.name, &decision{
		decision: DecisionDeny, decidedBy: DecidedBy{Kind: DecidedByNotFound, Rule: ""}, definite: true, tier: 0,
	}, newStates(&states, deny, modeNormal), newStates(&states, allow, modeNormal))
}

// UnsafeBypass writes a bypass to the audit sink and then returns the rows unchecked, as handed in. The reason is
// required and non-blank (else [KindUsage]); each row must have a valid key (else [KindRow]), which the audit entry
// lists, and nothing else of it is read. If the sink fails, the call fails with its error and returns no row.
func (g *Gate) UnsafeBypass(ctx context.Context, resource string, rows []map[string]any, reason string) (
	[]map[string]any, error,
) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return nil, err
	}

	if isBlank(reason) {
		return nil, usageError("UnsafeBypass needs a reason, which goes to the audit sink")
	}

	keys := make([]map[string]any, len(rows))

	for index, row := range rows {
		read, err := prepare(compiled.keyOnly, row, rowFailure(compiled.name))
		if err != nil {
			return nil, err
		}

		keys[index] = read.key()
	}

	entry := g.entry(AuditBypass)
	entry.Resource, entry.Keys, entry.Reason = compiled.name, keys, reason

	if err := g.audit(ctx, entry); err != nil {
		return nil, err
	}

	return slices.Clone(rows), nil
}
