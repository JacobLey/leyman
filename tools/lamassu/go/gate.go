package lamassu

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// GateOptions are what a gate is created with (SPEC.md section 7).
type GateOptions struct {
	Principal Principal
	// Now is the gate's time, which rules compare timestamps with: time.Now(), say. It is required, so a zero Now is a
	// usage error rather than 1970, when every expiry is still to come. The gate reads it in milliseconds.
	Now     time.Time
	Sources Sources
	// Audit receives audit entries, and is required. Calls running at the same time may call it at the same time, so
	// it must be safe for concurrent use (see [AuditSink]).
	Audit AuditSink
	// LoadConcurrency is how many loads one call may have in flight at once, where its loads don't depend on each
	// other: the viewer facts a scope reads, and so those of a page or a count. Zero means 1, and a negative value is a
	// usage error. 1 suits loaders bound to one connection, such as a pgx.Tx, which runs one query at a time: a write's
	// gate is made inside its transaction. Loaders backed by a pool may raise it, to at most what the pool holds, since
	// each load in flight holds a connection of its own.
	//
	//exhaustruct:optional
	LoadConcurrency int
}

// Gate decides rows for one principal at one time, for one request (SPEC.md section 7). Facts, loaded rows and the
// standings of delegations are memoized for its lifetime, and never shared with another gate. Its calls may run at
// the same time: a load in flight is shared, never asked twice, and so is a delegation's standing being decided, so
// the code rules it runs run once, audited by the call deciding it. A call that fails deciding a standing memoizes
// nothing, and a call awaiting it decides it itself. The audit sink may be called by several calls at once (see
// [AuditSink]).
type Gate struct {
	policy    *Policy
	principal Principal
	checked   checkedPrincipal
	now       int64
	sources   Sources
	audit     AuditSink
	// loadConcurrency is GateOptions.LoadConcurrency, at least 1.
	loadConcurrency int
	memo            memo
	// spent is set once the gate applies a write: every call after that is a usage error (SPEC.md section 7.5).
	spent atomic.Bool
}

// NewGate creates a gate. It fails with [KindUsage] for an input that isn't valid or a missing source a deny rule
// reads (SPEC.md section 5), since a gate that couldn't deny never starts, and with the audit sink's error when it
// refuses the entry of an [UnboundedService].
func NewGate(ctx context.Context, policy *Policy, options GateOptions) (*Gate, error) {
	if policy == nil {
		return nil, usageError("a gate needs a policy")
	}

	now, err := checkOptions(&options)
	if err != nil {
		return nil, err
	}

	if err := policy.checkSources(&options.Sources); err != nil {
		return nil, err
	}

	checked, err := policy.checkPrincipal(options.Principal)
	if err != nil {
		return nil, err
	}

	if missing := policy.missingSources(&options.Sources); len(missing) > 0 {
		return nil, usageError("missing sources for facts that deny rules read: %s. Without them the gate couldn't "+
			"deny, so it refuses to start", strings.Join(missing, ", "))
	}

	gate := &Gate{
		policy: policy, principal: options.Principal, checked: checked, now: now, sources: options.Sources,
		audit: options.Audit, loadConcurrency: max(options.LoadConcurrency, 1), memo: newMemo(), spent: atomic.Bool{},
	}

	if unbounded, ok := options.Principal.(UnboundedService); ok {
		entry := gate.entry(AuditUnboundedService)
		entry.Reason = unbounded.Reason

		if err := options.Audit(ctx, entry); err != nil {
			return nil, err
		}
	}

	return gate, nil
}

// checkOptions checks the options a gate takes as they are, rather than against the policy: the time, which it returns
// in milliseconds, the audit sink and the load concurrency.
func checkOptions(options *GateOptions) (int64, error) {
	if options.Now.IsZero() {
		return 0, usageError("now must be set: the gate's time, which rules compare timestamps with")
	}

	now, ok := safeInt64(options.Now.UnixMilli())
	if !ok {
		return 0, usageError("now must be within 2^53 milliseconds of the epoch")
	}

	if options.Audit == nil {
		return 0, usageError("audit must be a function, which receives bypasses and unbounded services")
	}

	if options.LoadConcurrency < 0 {
		return 0, usageError("loadConcurrency must not be negative: how many loads one call may have in flight at " +
			"once, where zero means 1")
	}

	return now, nil
}

func (g *Gate) entry(kind AuditKind) AuditEntry {
	return AuditEntry{Kind: kind, Principal: g.principal, Resource: "", Rule: "", Keys: nil, Reason: "", Now: g.now}
}

func (g *Gate) loaderContext() LoaderContext {
	return LoaderContext{Subject: g.checked.subject, Now: g.now}
}

func (g *Gate) ruleContext() RuleContext {
	return RuleContext{Now: g.now, Subject: g.checked.subject}
}

func (g *Gate) inScope(viewID string) bool {
	return g.checked.scope == nil || g.checked.scope[viewID]
}

// load is one call of a loader, for a viewer fact or a batch of row fact keys or row keys: done closes once it has
// loaded or failed, and a load in flight is awaited through it. A load succeeds or fails as a whole, so err is the
// failure of every key it asked for. It is written only before done closes.
type load struct {
	done chan struct{}
	err  error
}

func newLoad() *load {
	return &load{done: make(chan struct{}), err: nil}
}

// slot is a memoized viewer fact or row fact key (a checked value), or row key (a loaded row, nil when there is none),
// loaded by its load: nil for a value that needed no load. A slot is written only before its load's done closes, and
// the slots of one batch are allocated together.
type slot[T any] struct {
	load  *load
	value T
}

// settled is a slot that loaded: its value is in the memo.
func (s *slot[T]) settled() bool {
	if s.load == nil {
		return true
	}

	select {
	case <-s.load.done:
		return s.load.err == nil
	default:
		return false
	}
}

func (s *slot[T]) wait(ctx context.Context) error {
	if s.load == nil {
		return nil
	}

	select {
	case <-s.load.done:
		return s.load.err
	case <-ctx.Done():
		return fmt.Errorf("lamassu: awaiting a load: %w", ctx.Err())
	}
}

// shareLoad runs a load that other calls may await, under [context.WithoutCancel], so a caller that gives up (its
// context cancelled, or past its deadline) stops waiting without failing the load for the calls still waiting, or
// for the rest of the gate. The caller waits for it on its own context. A load that fails still fails every call
// awaiting it, as the load holds the error. A panic in the load reaches the caller when it is still waiting, and
// otherwise only fails the load, as a load that didn't return does.
func shareLoad(ctx context.Context, load func(ctx context.Context)) error {
	finished := make(chan any, 1)

	go func() {
		defer func() { finished <- recover() }()

		load(context.WithoutCancel(ctx))
	}()

	select {
	case recovered := <-finished:
		if recovered != nil {
			panic(recovered)
		}

		return nil
	case <-ctx.Done():
		return fmt.Errorf("lamassu: awaiting a load: %w", ctx.Err())
	}
}

func waitAll[T any](ctx context.Context, slots []*slot[T]) error {
	for _, waiting := range slots {
		if err := waiting.wait(ctx); err != nil {
			return err
		}
	}

	return nil
}

// deciding is a call's claim on a delegation standing it is deciding: done closes once the call has memoized it, or
// failed and memoized nothing.
type deciding struct {
	id   string
	done chan struct{}
}

// awaitStandings waits for the claims of standings other calls are deciding, or until the context ends.
func awaitStandings(ctx context.Context, claims []*deciding) error {
	for _, claim := range claims {
		select {
		case <-claim.done:
		case <-ctx.Done():
			return fmt.Errorf("lamassu: awaiting a delegation's standing: %w", ctx.Err())
		}
	}

	return nil
}

// memo holds a gate's loads (SPEC.md section 7.5): viewer facts by name, row facts by `resource.fact` then key id,
// rows by resource then key id, and delegation standings by rules in play, view and key id, with the claims of those
// a call is deciding.
type memo struct {
	mu       sync.Mutex
	viewer   map[string]*slot[checked]
	facts    map[string]map[string]*slot[checked]
	rows     map[string]map[string]*slot[loadedRow]
	visible  map[string]partial
	deciding map[string]*deciding
	// approvals are what the gate approved, each with the rows it decided on.
	approvals map[*Approval]*heldWrite
}

func newMemo() memo {
	return memo{
		mu: sync.Mutex{}, viewer: map[string]*slot[checked]{}, facts: map[string]map[string]*slot[checked]{},
		rows: map[string]map[string]*slot[loadedRow]{}, visible: map[string]partial{}, deciding: map[string]*deciding{},
		approvals: map[*Approval]*heldWrite{},
	}
}

// release memoizes the standings a call decided, nil when it failed, and releases its claims.
func (m *memo) release(claims []*deciding, standings map[string]partial) {
	m.mu.Lock()
	defer m.mu.Unlock()

	maps.Copy(m.visible, standings)

	for _, claim := range claims {
		delete(m.deciding, claim.id)
		close(claim.done)
	}
}

func slotsOf[T any](slots map[string]map[string]*slot[T], id string) map[string]*slot[T] {
	byKey, ok := slots[id]
	if !ok {
		byKey = map[string]*slot[T]{}
		slots[id] = byKey
	}

	return byKey
}

// loadViewerFact loads a viewer fact once per gate: a call asking while another loads it awaits that load.
func (g *Gate) loadViewerFact(ctx context.Context, entry *tierEntry) error {
	g.memo.mu.Lock()
	loading, asked := g.memo.viewer[entry.name]

	if !asked {
		loading = &slot[checked]{load: newLoad(), value: checked{value: nil, raw: nil}}
		g.memo.viewer[entry.name] = loading
	}
	g.memo.mu.Unlock()

	if !asked {
		err := shareLoad(ctx, func(ctx context.Context) {
			returned := false

			defer func() {
				// A loader that panics leaves this error for every call awaiting it, so they fail closed
				if !returned {
					loading.load.err = loaderError(entry.name, "didn't return")
				}

				close(loading.load.done)
			}()

			loading.value, loading.load.err = g.viewerFact(ctx, entry)
			returned = true
		})
		if err != nil {
			return err
		}
	}

	return loading.wait(ctx)
}

// viewerFact calls a viewer fact's loader, and checks its value.
func (g *Gate) viewerFact(ctx context.Context, entry *tierEntry) (checked, error) {
	value, err := g.sources.viewerFact(entry.name)(ctx, g.loaderContext())
	if err != nil {
		return checked{value: nil, raw: nil}, err
	}

	read, message := checkValue(entry.typ, value, true)
	if message != "" {
		return checked{value: nil, raw: nil}, loaderError(entry.name, "%s", message)
	}

	return read, nil
}

// callLoader calls a batched loader with keys of some columns, given as their values, checking it answered every key
// in order.
func (g *Gate) callLoader(ctx context.Context, name string, loader BatchLoader, columns []string, keys [][]any) (
	[]Answer, error,
) {
	// The loader gets keys of its own, so a change it makes to one reaches nothing the gate holds
	given := make([]map[string]any, len(keys))
	for index, values := range keys {
		given[index] = keyMap(columns, values)
	}

	answers, err := loader(ctx, g.loaderContext(), given)
	if err != nil {
		return nil, err
	}

	for index, values := range keys {
		if index >= len(answers) || !answers[index].Answered {
			return nil, loaderError(name, "didn't answer key %s (nil is an answer only with Answered set; a missing "+
				"one fails closed)", jsonText(keyMap(columns, values)))
		}
	}

	if len(answers) > len(keys) {
		return nil, loaderError(name, "returned %d answers for %d keys", len(answers), len(keys))
	}

	return answers, nil
}

// wanted are the keys a load asks for, each once, in the order first needed, as the values of their columns, and the
// slots it settles.
type wanted[T any] struct {
	load  *load
	ids   []string
	keys  [][]any
	slots []*slot[T]
}

func (w *wanted[T]) add(keyID string, key []any, loading *slot[T]) {
	if w.load == nil {
		w.load = newLoad()
	}

	loading.load = w.load
	w.ids = append(w.ids, keyID)
	w.keys = append(w.keys, key)
	w.slots = append(w.slots, loading)
}

// fill settles a batch's slots: with each value, or every one with the batch's error.
func (w *wanted[T]) fill(values []T, err error) {
	if err == nil {
		for index, loading := range w.slots {
			loading.value = values[index]
		}
	}

	w.load.err = err

	close(w.load.done)
}

// isUnmatched reports whether a relational fact's key, given as the values of its columns, matches no row of its
// relation: a key column of the row is null, or the relation matches the subject and there is none (SPEC.md section
// 7.5).
func (g *Gate) isUnmatched(entry *tierEntry, key []any) bool {
	if entry.relation == "" {
		return false
	}

	if slices.Contains(key, nil) {
		return true
	}

	return entry.relation == relationKeyAndSubject && g.checked.subject == nil
}

// absentOf is a relational fact's value for a key matching no row: an empty set, a null record, or false.
func absentOf(typ *valueType) checked {
	if typ.kind == setType {
		return checked{value: valueSet{}, raw: []any{}}
	}

	if typ.kind == recordType {
		return checked{value: nil, raw: nil}
	}

	return checked{value: false, raw: false}
}

// factKeys are the keys of a row fact for some rows, as the values of its key columns, and their ids.
func factKeys(resource *compiledResource, entry *tierEntry, rows []*prepared) ([][]any, []string) {
	keys, ids := make([][]any, len(rows)), make([]string, len(rows))

	// A fact keyed by the row's key has the row's key values and id
	isRowKey := slices.Equal(entry.key, resource.key)

	for index, row := range rows {
		if isRowKey {
			keys[index], ids[index] = row.keyValues(), row.keyID
		} else {
			keys[index] = row.valuesOf(entry.key)
			ids[index] = idOf(keys[index])
		}
	}

	return keys, ids
}

// loadRowFact loads a row fact for the distinct keys of some rows that no call has asked for yet, in the order of the
// rows, and awaits every key the rows need, including those another call is loading. It returns each row's slot, settled.
func (g *Gate) loadRowFact(ctx context.Context, resource *compiledResource, entry *tierEntry, rows []*prepared) (
	[]*slot[checked], error,
) {
	factID := resource.name + "." + entry.name
	needed := make([]*slot[checked], len(rows))
	keys, ids := factKeys(resource, entry, rows)
	asking := wanted[checked]{load: nil, ids: nil, keys: nil, slots: nil}

	g.memo.mu.Lock()
	byKey := slotsOf(g.memo.facts, factID)

	// The keys no call has asked for are counted first, each claimed with a nil slot, so their slots are allocated
	// together
	fresh := 0

	for _, keyID := range ids {
		if _, ok := byKey[keyID]; !ok {
			byKey[keyID] = nil
			fresh++
		}
	}

	batch := make([]slot[checked], fresh)
	asking.ids, asking.keys, asking.slots = make([]string, 0, fresh), make([][]any, 0, fresh), make([]*slot[checked], 0, fresh)

	for index := range rows {
		loading := byKey[ids[index]]

		if loading == nil {
			loading = &batch[0]
			batch = batch[1:]
			byKey[ids[index]] = loading

			if g.isUnmatched(entry, keys[index]) {
				// A null key matches no row of the relation, as `NULL = x` never holds in SQL: the absent value,
				// without asking the loader
				loading.value = absentOf(entry.typ)
			} else {
				asking.add(ids[index], keys[index], loading)
			}
		}

		needed[index] = loading
	}
	g.memo.mu.Unlock()

	if len(asking.ids) > 0 {
		err := shareLoad(ctx, func(ctx context.Context) {
			values, err := g.answerFacts(ctx, factID, resource.name, entry, asking)
			asking.fill(values, err)
		})
		if err != nil {
			return nil, err
		}
	}

	return needed, waitAll(ctx, needed)
}

func (g *Gate) answerFacts(ctx context.Context, factID, resource string, entry *tierEntry, asking wanted[checked]) (
	[]checked, error,
) {
	defer func() {
		if recovered := recover(); recovered != nil {
			asking.fill(nil, loaderError(factID, "panicked"))
			panic(recovered)
		}
	}()

	answers, err := g.callLoader(ctx, factID, g.sources.rowFact(resource, entry.name), entry.key, asking.keys)
	if err != nil {
		return nil, err
	}

	values := make([]checked, len(answers))

	for index, answer := range answers {
		read, message := checkValue(entry.typ, answer.Value, true)
		if message != "" {
			return nil, loaderError(factID, "key %s: %s", asking.ids[index], message)
		}

		values[index] = read
	}

	return values, nil
}

// keyRef is a key to load a row by: its id and its columns' values as rules read them, in key order.
type keyRef struct {
	id     string
	values []any
}

// loadRows loads rows by key through the resource's loader, memoized for the gate: keys another call is loading are
// awaited, not asked again. It returns each key's row, nil when there is none.
func (g *Gate) loadRows(ctx context.Context, resource *compiledResource, keys []keyRef) (map[string]loadedRow, error) {
	needed := make([]*slot[loadedRow], len(keys))

	g.memo.mu.Lock()
	byKey := slotsOf(g.memo.rows, resource.name)
	asking := unasked(byKey, keys)

	loader := g.sources.load(resource.name)
	if len(asking.ids) > 0 && loader == nil {
		g.memo.mu.Unlock()

		return nil, usageError("no loader for %s (Sources.Resources[%q].Load)", resource.name, resource.name)
	}

	if len(asking.ids) > 0 {
		asking.claim(byKey)
	}

	for index, key := range keys {
		needed[index] = byKey[key.id]
	}
	g.memo.mu.Unlock()

	if len(asking.ids) > 0 {
		err := shareLoad(ctx, func(ctx context.Context) {
			rows, err := g.answerRows(ctx, resource, loader, asking)
			asking.fill(rows, err)
		})
		if err != nil {
			return nil, err
		}
	}

	if err := waitAll(ctx, needed); err != nil {
		return nil, err
	}

	out := make(map[string]loadedRow, len(keys))
	for index, key := range keys {
		out[key.id] = needed[index].value
	}

	return out, nil
}

// unasked are the keys no call has asked for, each once, in order.
func unasked(byKey map[string]*slot[loadedRow], keys []keyRef) wanted[loadedRow] {
	out := wanted[loadedRow]{load: nil, ids: nil, keys: nil, slots: nil}
	asked := map[string]bool{}

	for _, key := range keys {
		if _, ok := byKey[key.id]; !ok && !asked[key.id] {
			asked[key.id] = true
			out.ids = append(out.ids, key.id)
			out.keys = append(out.keys, key.values)
		}
	}

	return out
}

// claim memoizes the slots of the keys a load asks for as in flight, allocated together.
func (w *wanted[T]) claim(byKey map[string]*slot[T]) {
	w.load = newLoad()
	batch := make([]slot[T], len(w.ids))
	w.slots = make([]*slot[T], len(w.ids))

	for index, keyID := range w.ids {
		batch[index].load = w.load
		w.slots[index] = &batch[index]
		byKey[keyID] = &batch[index]
	}
}

func (g *Gate) answerRows(ctx context.Context, resource *compiledResource, loader BatchLoader,
	asking wanted[loadedRow],
) (
	[]loadedRow, error,
) {
	defer func() {
		if recovered := recover(); recovered != nil {
			asking.fill(nil, loaderError(resource.name, "panicked"))
			panic(recovered)
		}
	}()

	answers, err := g.callLoader(ctx, resource.name, loader, resource.key, asking.keys)
	if err != nil {
		return nil, err
	}

	rows := make([]loadedRow, len(answers))

	for index, answer := range answers {
		given, isRow := answer.Value.(map[string]any)

		// No row: nil, or a nil map
		if answer.Value == nil || (isRow && given == nil) {
			continue
		}

		var row loadedRow
		if isRow {
			row = copyColumns(resource, given)
		}

		if !isRow || keyIDOf(resource, row) != asking.ids[index] {
			return nil, loaderError(resource.name, "answered key %s with a row of another key",
				jsonText(keyMap(resource.key, asking.keys[index])))
		}

		rows[index] = row
	}

	return rows, nil
}

// loadedRow is the memo's copy of a loaded row: the resource's columns as the loader gave them, in the order of its
// columnNames, with absentColumn for one the loader's row doesn't have. A nil loadedRow is no row.
type loadedRow []any

// absentColumn stands in a loadedRow for a column the loader's row doesn't have. It isn't null: a call that reads the
// column fails, whatever its type.
type absentColumn struct{}

// column is a column's value as given, and whether the row has it.
func (r loadedRow) column(resource *compiledResource, column string) (any, bool) {
	value := r[resource.index[column]]
	if _, isAbsent := value.(absentColumn); isAbsent {
		return nil, false
	}

	return value, true
}

// copyColumns copies the declared columns a loaded row has, so the memo holds a row no later change to the loader's
// map reaches: sets and records are copied too.
func copyColumns(resource *compiledResource, row map[string]any) loadedRow {
	out := make(loadedRow, len(resource.columnNames))

	for index, column := range resource.columnNames {
		value, ok := row[column]
		if !ok {
			out[index] = absentColumn{}

			continue
		}

		// A value that doesn't match its type is copied as is, and fails when a call reads it
		if read, message := checkValue(resource.columns[column], value, true); message == "" {
			value = read.raw
		}

		out[index] = value
	}

	return out
}

// keyIDOf is the key id of a loaded row, from its key columns as rules read them, or "" when a key column doesn't
// hold a value of its type.
func keyIDOf(resource *compiledResource, row loadedRow) string {
	values := make([]any, len(resource.key))

	for index, column := range resource.key {
		value, present := row.column(resource, column)

		read, message := checkValue(resource.columns[column], value, present)
		if message != "" {
			return ""
		}

		values[index] = read.value
	}

	return idOf(values)
}
