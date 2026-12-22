package lamassu

import (
	"context"
	"slices"
	"strings"
)

// Pages and counts over candidate rows from the app's fetcher (SPEC.md section 7.7).

// CandidateRequest is what a [Fetcher] is asked for: at most Limit candidates that come strictly after the position
// After (nil for the start). With an Order, the candidates come in that order, then by key ascending, and a position
// is the key's columns then the order's; without one (Order is empty), they come in an order of the fetcher's own, and
// a position is the key. It may use Scope to select fewer rows, or ignore it.
type CandidateRequest struct {
	After map[string]any
	Limit int
	Scope Scope
	Order []PageOrder
}

// Candidates are what a [Fetcher] returns: rows, or the positions of rows a query the gate has no say over returned (a
// join, whose other columns may come from another row), of which only the position's columns are read: the key, by
// which the gate loads the row, and in an ordered page the order columns, from which the walk goes on whether or not
// the row is still there.
type Candidates struct {
	list   []map[string]any
	byKeys bool
}

// RowCandidates are candidate rows.
func RowCandidates(rows []map[string]any) Candidates {
	return Candidates{list: rows, byKeys: false}
}

// KeyCandidates are the positions of candidate rows (their keys, without an order), whose rows the gate loads by key
// through the resource's Load.
func KeyCandidates(keys []map[string]any) Candidates {
	return Candidates{list: keys, byKeys: true}
}

// Rows are the candidate rows, for tools that check a fetcher. It is false for key candidates. The rows are copies:
// a change to one doesn't reach the candidates.
func (c Candidates) Rows() ([]map[string]any, bool) {
	if c.byKeys {
		return nil, false
	}

	return cloneRows(c.list), true
}

// Keys are the candidate keys, for tools that check a fetcher. It is false for candidate rows. The keys are copies:
// a change to one doesn't reach the candidates.
func (c Candidates) Keys() ([]map[string]any, bool) {
	if !c.byKeys {
		return nil, false
	}

	return cloneRows(c.list), true
}

func cloneRows(rows []map[string]any) []map[string]any {
	out := make([]map[string]any, len(rows))
	for index, row := range rows {
		out[index] = cloneRow(row)
	}

	return out
}

// Fetcher returns candidates of a resource for pages and counts. An error fails the call unchanged.
type Fetcher func(ctx context.Context, request CandidateRequest) (Candidates, error)

// CursorMode says how cursors cross to the caller, who may change them: sealed by the app, or plain positions. Its zero
// value is neither, which is a usage error, so the choice is always explicit. A cursor names a row the caller may not
// see, and in an ordered page holds its order columns' values.
type CursorMode struct {
	seal  func(ctx context.Context, key map[string]any) (string, error)
	open  func(ctx context.Context, cursor string) (map[string]any, error)
	plain bool
}

// SealedCursors seals each cursor with the app's own functions, which seal with a secret of the app's (the gate holds
// none): a next cursor is seal of the position, and an After cursor must be a string open turns back into a
// position. An error seal returns fails the call unchanged; one open returns fails it with a [KindUsage] error (SPEC.md
// section 7.7), whose [Error.Cause] it is, so [errors.Is] still finds a cancelled context.
func SealedCursors(
	seal func(ctx context.Context, key map[string]any) (string, error),
	open func(ctx context.Context, cursor string) (map[string]any, error),
) CursorMode {
	return CursorMode{seal: seal, open: open, plain: false}
}

// UnsafePlainCursors hands cursors to the caller as plain positions, which a client may change to any position. In an
// ordered page a plain cursor shows the last candidate's order values, which may be a row the caller can't see.
func UnsafePlainCursors() CursorMode {
	return CursorMode{seal: nil, open: nil, plain: true}
}

// PageOptions are a page's (SPEC.md section 7.7).
type PageOptions struct {
	Views  Views
	Fetch  Fetcher
	Cursor CursorMode
	// Limit is the most visible rows the page holds: a positive integer.
	Limit int
	// After is where the page starts, nil for the start: with sealed cursors a string a call returned, and with
	// plain ones a position (a map of the key's and the order's columns).
	After any
	// Order is the page's order, then the key ascending; nil is the fetcher's own order (SPEC.md section 7.7).
	Order []PageOrder
	// BatchSize is how many candidates each fetch asks for; zero is Limit.
	BatchSize int
	// MaxFetches is the most fetches the page makes: a positive integer.
	MaxFetches int
}

// PageResult is a page: its visible rows, in order (as [Gate.Filter] returns them), and the cursor of the last
// candidate it looked at, nil when it reached the end. A page may hold fewer rows than its limit, or none, and still
// have a next cursor: the fetches ran out first.
type PageResult struct {
	Visible    []map[string]any `json:"visible"`
	NextCursor any              `json:"nextCursor"`
}

// CountOptions are a count's: as [PageOptions], without a limit, optional views or an order, since a count has no
// order (its fetcher is asked with an empty one).
type CountOptions struct {
	Views  []string
	Fetch  Fetcher
	Cursor CursorMode
	After  any
	// BatchSize is how many candidates each fetch asks for: a positive integer.
	BatchSize  int
	MaxFetches int
}

// CountResult is a count of the visible rows, and the cursor to continue it from, nil when it reached the end.
type CountResult struct {
	Count      int `json:"count"`
	NextCursor any `json:"nextCursor"`
}

// walk is a page or count: the candidates it fetches, and the visible rows it counts.
type walk struct {
	resource   *compiledResource
	views      Views
	fetch      Fetcher
	cursor     CursorMode
	after      any
	batchSize  int
	maxFetches int
	// limit is a page's, 0 for a count.
	limit   int
	visible []map[string]any
	count   int
	// order is a page's, checked when the walk starts, and columns its positions'.
	order   []PageOrder
	columns []string
	// seen are the positions the walk was handed each key at, after's included, by key id then position id.
	seen map[string]map[string]bool
}

// Page fetches up to MaxFetches batches of candidates, each after the last candidate before it, and gates each batch
// as [Gate.Filter] does, until it holds Limit visible rows, a batch is shorter than asked (the end), or the fetches
// run out. A candidate whose key the walk was handed before at the same position is a [KindLoader] error, before its
// batch is gated; one whose key it was handed before only at other positions (a row whose order values changed
// between fetches) is skipped, though the walk goes on from its position (SPEC.md section 7.7).
func (g *Gate) Page(ctx context.Context, resource string, options PageOptions) (PageResult, error) {
	if options.Limit <= 0 {
		return PageResult{}, usageError("limit must be a positive integer")
	}

	batchSize := options.BatchSize
	if batchSize == 0 {
		batchSize = options.Limit
	}

	run := &walk{
		resource: nil, views: options.Views, fetch: options.Fetch, cursor: options.Cursor, after: options.After,
		batchSize: batchSize, maxFetches: options.MaxFetches, limit: options.Limit, visible: []map[string]any{},
		count: 0, order: options.Order, columns: nil, seen: map[string]map[string]bool{},
	}

	next, err := g.walk(ctx, resource, run)
	if err != nil {
		return PageResult{}, err
	}

	return PageResult{Visible: run.visible, NextCursor: next}, nil
}

// CountVisible counts the visible rows as [Gate.Page] walks them, without a limit, so a count over more than
// MaxFetches batches continues from the next cursor.
func (g *Gate) CountVisible(ctx context.Context, resource string, options CountOptions) (CountResult, error) {
	run := &walk{
		resource: nil, views: Views{Required: options.Views, Optional: nil}, fetch: options.Fetch,
		cursor: options.Cursor, after: options.After, batchSize: options.BatchSize, maxFetches: options.MaxFetches,
		limit: 0, visible: nil, count: 0, order: nil, columns: nil, seen: map[string]map[string]bool{},
	}

	next, err := g.walk(ctx, resource, run)
	if err != nil {
		return CountResult{}, err
	}

	return CountResult{Count: run.count, NextCursor: next}, nil
}

// walkStart is the key a walk starts after: none when keyID is empty.
type walkStart struct {
	keyID string
	key   map[string]any
	// positionID is the id of its position.
	positionID string
}

// start checks a walk's arguments and opens its cursor.
func (g *Gate) start(ctx context.Context, resource string, run *walk) (walkStart, error) {
	none := walkStart{keyID: "", key: nil, positionID: ""}

	compiled, err := g.resourceOf(resource)
	if err != nil {
		return none, err
	}

	run.resource = compiled

	required, _, err := viewRequest(compiled, run.views)
	if err != nil {
		return none, err
	}

	if run.order, err = checkOrder(compiled, required, run.order); err != nil {
		return none, err
	}

	run.columns = positionColumns(compiled, run.order)

	if run.fetch == nil {
		return none, usageError("fetch is required")
	}

	if run.batchSize <= 0 {
		return none, usageError("batchSize must be a positive integer")
	}

	if run.maxFetches <= 0 {
		return none, usageError("maxFetches must be a positive integer")
	}

	return g.openAfter(ctx, run)
}

func (g *Gate) openAfter(ctx context.Context, run *walk) (walkStart, error) {
	resource, cursor, after := run.resource, run.cursor, run.after
	none := walkStart{keyID: "", key: nil, positionID: ""}

	if !cursor.plain && (cursor.seal == nil || cursor.open == nil) {
		return none, usageError("cursor must be SealedCursors, with functions that seal and open it, or " +
			"UnsafePlainCursors")
	}

	if after == nil {
		return none, nil
	}

	position, err := openPosition(ctx, cursor, after)
	if err != nil {
		return none, err
	}

	if position == nil || len(position) != len(run.columns) {
		name := "position"
		if len(run.order) == 0 {
			name = "key"
		}

		return none, usageError("after must be a %s of %s: { %s }", name, resource.name,
			strings.Join(run.columns, ", "))
	}

	read, err := prepare(newLayout(resource, run.columns), position, func(column, message string) error {
		return usageError("after %s %s", column, message)
	})
	if err != nil {
		return none, err
	}

	return walkStart{keyID: read.keyID, key: keyMap(run.columns, read.values), positionID: idOf(read.values)}, nil
}

// openPosition is the position a cursor names: a plain one as given, or a sealed one opened (nil when it isn't one).
func openPosition(ctx context.Context, cursor CursorMode, after any) (map[string]any, error) {
	if cursor.plain {
		key, _ := after.(map[string]any)

		return key, nil
	}

	sealed, ok := after.(string)
	if !ok {
		return nil, usageError("after must be a cursor a call returned, a string")
	}

	position, err := cursor.open(ctx, sealed)
	if err != nil {
		opening := usageError("after can't be opened as a cursor this app sealed")
		opening.Cause = err

		return nil, opening
	}

	return position, nil
}

func (g *Gate) walk(ctx context.Context, resource string, run *walk) (any, error) {
	start, err := g.start(ctx, resource, run)
	if err != nil {
		return nil, err
	}

	cursor := start.key

	if start.keyID != "" {
		run.seen[start.keyID] = map[string]bool{start.positionID: true}
	}

	scope, err := g.deriveScope(ctx, run.resource, run.views.Required)
	if err != nil {
		return nil, err
	}

	for range run.maxFetches {
		request := CandidateRequest{
			After: cloneRow(cursor), Limit: run.batchSize, Scope: scope, Order: slices.Clone(run.order),
		}

		results, isLast, err := g.batch(ctx, run, request)
		if err != nil {
			return nil, err
		}

		next, isDone := run.take(results, isLast)
		if isDone {
			return g.seal(ctx, run.cursor, next)
		}

		cursor = next
	}

	return g.seal(ctx, run.cursor, cursor)
}

// take counts a batch's visible rows, up to a page's limit. It returns the position of the last candidate it looked
// at, and whether the walk is done: at the limit, or at the end, when the next cursor is nil.
func (w *walk) take(results []candidate, isLast bool) (map[string]any, bool) {
	// Read from the row the fetcher returned, or the position it named, never from a row loaded
	cursor := func(result candidate) map[string]any {
		return keyMap(w.columns, result.row.valuesOf(w.columns))
	}

	for index, result := range results {
		if result.output != nil {
			w.count++

			// A count keeps no rows
			if w.limit > 0 {
				w.visible = append(w.visible, result.output)
			}
		}

		// A count has no limit: it walks to the end, or until the fetches run out
		if w.limit > 0 && w.count == w.limit {
			if isLast && index == len(results)-1 {
				return nil, true
			}

			return cursor(result), true
		}
	}

	if isLast {
		return nil, true
	}

	// A batch that isn't the last is full, so it has a last candidate
	return cursor(results[len(results)-1]), false
}

// batch fetches and gates one batch of candidates, every one in order, a skipped one (see admit) never visible.
// isLast is a batch shorter than asked for, the end.
func (g *Gate) batch(ctx context.Context, run *walk, request CandidateRequest) ([]candidate, bool, error) {
	answer, err := run.fetch(ctx, request)
	if err != nil {
		return nil, false, err
	}

	if len(answer.list) > run.batchSize {
		return nil, false, loaderError(run.resource.name+" fetch", "must return at most the %d rows asked for, or "+
			"keys of as many", run.batchSize)
	}

	results, err := g.candidates(ctx, run, answer)
	if err != nil {
		return nil, false, err
	}

	return results, len(answer.list) < run.batchSize, nil
}

// admit records that the walk was handed a candidate's key at its position (SPEC.md section 7.7). It admits a key
// the walk wasn't handed before, to be gated. A key handed before at another position only is a row whose order
// values changed between fetches (only an ordered walk meets one, since an unordered position is the key): it was
// gated where first handed, so it is skipped. A key handed before at this position is a fetcher that didn't advance,
// which would loop or count a row twice: a loader error.
func (w *walk) admit(row *prepared) (bool, error) {
	// A position's id, from its columns as rules read them
	position := idOf(row.valuesOf(w.columns))

	positions, isHanded := w.seen[row.keyID]
	if !isHanded {
		w.seen[row.keyID] = map[string]bool{position: true}

		return true, nil
	}

	if positions[position] {
		return false, loaderError(w.resource.name+" fetch", "returned the key %s again at a position it had: each "+
			"batch must come after every position before it", jsonText(row.key()))
	}

	positions[position] = true

	return false, nil
}

// seal is a walk's next cursor: nil at the end, else the position, sealed unless cursors are plain.
func (g *Gate) seal(ctx context.Context, cursor CursorMode, next map[string]any) (any, error) {
	if next == nil {
		return nil, nil //nolint:nilnil // The end of the walk: no next cursor, and JSON's null
	}

	if cursor.plain {
		return next, nil
	}

	return cursor.seal(ctx, next)
}

// candidate is a candidate's position, and the row the caller gets, nil when it isn't visible or was skipped.
type candidate struct {
	row    *prepared
	output map[string]any
}

// batchRead is a batch's candidates as the walk admits them, in order, each with whether it is gated.
type batchRead struct {
	walk       *walk
	candidates []candidate
	admitted   []bool
}

// record hands a candidate to the walk to admit, and keeps it.
func (b *batchRead) record(row *prepared) (bool, error) {
	isAdmitted, err := b.walk.admit(row)
	b.candidates = append(b.candidates, candidate{row: row, output: nil})
	b.admitted = append(b.admitted, isAdmitted)

	return isAdmitted, err
}

// results are every candidate, in order, each gated one with what the gate decided of it.
func (b *batchRead) results(decided gated) []candidate {
	next := 0

	for index := range b.candidates {
		if b.admitted[index] {
			b.candidates[index].output = decided.results[next]
			next++
		}
	}

	return b.candidates
}

// candidates checks every candidate of a batch, then gates those the walk admits as [Gate.Filter] does, or for keys
// as [Gate.FromKeys] does: a key with no row is a candidate that isn't visible, and an invalid key is the fetcher's
// loader error. It returns every candidate, in order.
func (g *Gate) candidates(ctx context.Context, run *walk, answer Candidates) ([]candidate, error) {
	read := &batchRead{walk: run, candidates: []candidate{}, admitted: []bool{}}

	if !answer.byKeys {
		decided, err := g.gated(ctx, run.resource, rowsGiven(answer.list, rowFailure(run.resource.name)),
			run.views, read.record)
		if err != nil {
			return nil, err
		}

		return read.results(decided), nil
	}

	loaded, err := g.loadCandidateKeys(ctx, run.resource, answer.list, run.columns, read.record)
	if err != nil {
		return nil, err
	}

	// A key with no row isn't gated: it is a candidate that isn't visible
	found := []loadedRow{}

	for index, key := range read.candidates {
		read.admitted[index] = read.admitted[index] && loaded[key.row.keyID] != nil
		if read.admitted[index] {
			found = append(found, loaded[key.row.keyID])
		}
	}

	decided, err := g.gated(ctx, run.resource, rowsLoaded(found), run.views, nil)
	if err != nil {
		return nil, err
	}

	return read.results(decided), nil
}

// loadCandidateKeys checks a fetcher's positions, reading only their columns (anything else a query returned may
// belong to another row), an invalid one being its loader error; then hands each to admit, in order, and loads the
// rows of those it admits by key.
func (g *Gate) loadCandidateKeys(ctx context.Context, resource *compiledResource, keys []map[string]any,
	columns []string, admit admission,
) (map[string]loadedRow, error) {
	fail := func(column, message string) error {
		return loaderError(resource.name+" fetch", "position %s %s", column, message)
	}

	checked := make([]*prepared, len(keys))
	positions := newLayout(resource, columns)

	for index, key := range keys {
		read, err := prepare(positions, key, fail)
		if err != nil {
			return nil, err
		}

		checked[index] = read
	}

	refs := []keyRef{}

	for _, read := range checked {
		isAdmitted, err := admit(read)
		if err != nil {
			return nil, err
		}

		if isAdmitted {
			refs = append(refs, keyRef{id: read.keyID, values: read.keyValues()})
		}
	}

	return g.loadRows(ctx, resource, refs)
}

// CountExact calls count with the scope of the views and returns its answer, a non-negative integer (else
// [KindLoader]). It is a usage error, before anything loads, unless the policy makes the scope of every view exact
// for the principal's kind, as [Policy.Describe] reports it: an endpoint that counts works for every principal of a
// kind or for none.
func (g *Gate) CountExact(ctx context.Context, resource string, views []string,
	count func(ctx context.Context, scope Scope) (int, error),
) (int, error) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return 0, err
	}

	if count == nil {
		return 0, usageError("CountExact needs a function that counts the scope's rows")
	}

	required, _, err := viewRequest(compiled, Views{Required: views, Optional: nil})
	if err != nil {
		return 0, err
	}

	paths := []string{}

	for _, view := range required {
		for _, leaf := range g.policy.viewWidening(compiled, view, g.checked.play) {
			paths = append(paths, leaf.Path)
		}
	}

	if len(paths) > 0 {
		return 0, usageError("CountExact needs an exact scope, and %s is widened at %s", compiled.name,
			strings.Join(paths, ", "))
	}

	scope, err := g.deriveScope(ctx, compiled, views)
	if err != nil {
		return 0, err
	}

	counted, err := count(ctx, scope)
	if err != nil {
		return 0, err
	}

	if counted < 0 {
		return 0, loaderError(compiled.name+" count", "must return a non-negative integer, not %d", counted)
	}

	return counted, nil
}

// AuditUncheckedAggregate is written on each [UnsafeUncheckedAggregate], before it runs the aggregate.
const AuditUncheckedAggregate AuditKind = "unchecked-aggregate"

// UnsafeUncheckedAggregate writes an unchecked aggregate to the gate's audit sink and then runs it, returning what it
// returns: for a fixed aggregate the gate can't check row by row, such as a total across every principal. The reason
// is required and non-blank (else [KindUsage]); if the sink fails, the call fails with its error and run isn't
// called.
//
//nolint:ireturn // It returns what the aggregate returns
func UnsafeUncheckedAggregate[T any](ctx context.Context, gate *Gate, resource, reason string,
	run func(ctx context.Context) (T, error),
) (T, error) {
	var zero T

	compiled, err := gate.resourceOf(resource)
	if err != nil {
		return zero, err
	}

	if isBlank(reason) {
		return zero, usageError("UnsafeUncheckedAggregate needs a reason, which goes to the audit sink")
	}

	if run == nil {
		return zero, usageError("UnsafeUncheckedAggregate needs a function to run, checked before it is audited")
	}

	entry := gate.entry(AuditUncheckedAggregate)
	entry.Resource, entry.Reason = compiled.name, reason

	if err := gate.audit(ctx, entry); err != nil {
		return zero, err
	}

	return run(ctx)
}
