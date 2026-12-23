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
// the same time: a load in flight is shared, never asked twice, and lasts as long as a call needs it (see [Sources]).
// So is a delegation's standing being decided, so the code rules it runs run once, audited by the call deciding it. A
// call that fails deciding a standing memoizes nothing, and a call awaiting it decides it itself. The audit sink may be
// called by several calls at once (see [AuditSink]).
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
	if policy == nil || policy.doc == nil {
		return nil, usageError("a gate needs a policy, from ParsePolicy or DefinePolicy")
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

	now, ok := millisecondsOf(options.Now)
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

	return contextEnded(ctx)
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
	if err := contextEnded(ctx); err != nil {
		return err
	}

	var started *load

	g.memo.mu.Lock()
	loading, asked := g.memo.viewer[entry.name]

	if !asked {
		started = newLoad(func() { delete(g.memo.viewer, entry.name) })
		loading = &slot[checked]{load: started, value: checked{value: nil, raw: nil}}
		g.memo.viewer[entry.name] = loading

		started.start(ctx, entry.name, func(ctx context.Context) error {
			var err error

			loading.value, err = g.viewerFact(ctx, entry)

			return err
		})
	}

	loads := join([]*slot[checked]{loading})
	g.memo.mu.Unlock()

	return g.memo.await(ctx, loads, started)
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

// keysGiven are the keys a loader is called with, from the values of their columns. They are the loader's own, so a
// change it makes to one reaches nothing the gate holds.
func keysGiven(columns []string, keys [][]any) []map[string]any {
	given := make([]map[string]any, len(keys))
	for index, values := range keys {
		given[index] = keyMap(columns, values)
	}

	return given
}

// wanted are the keys a load asks for, each once, in the order first needed, as the values of their columns, and the
// slots it settles.
type wanted[T any] struct {
	load  *load
	ids   []string
	keys  [][]any
	slots []*slot[T]
}

// add asks for a key, whose slot in the memo is loading: byKey holds it.
func (w *wanted[T]) add(byKey map[string]*slot[T], keyID string, key []any, loading *slot[T]) {
	if w.load == nil {
		w.load = newLoad(func() { w.forget(byKey) })
	}

	loading.load = w.load
	w.ids = append(w.ids, keyID)
	w.keys = append(w.keys, key)
	w.slots = append(w.slots, loading)
}

func (w *wanted[T]) forget(byKey map[string]*slot[T]) {
	for _, keyID := range w.ids {
		delete(byKey, keyID)
	}
}

// start loads the keys asked for, when there are any, and settles their slots with the values load returns, one per
// key. It returns the load, or nil when no key was asked for.
func (w *wanted[T]) start(ctx context.Context, name string, answer func(ctx context.Context) ([]T, error)) *load {
	if w.load == nil {
		return nil
	}

	w.load.start(ctx, name, func(ctx context.Context) error {
		values, err := answer(ctx)
		if err != nil {
			return err
		}

		for index, loading := range w.slots {
			loading.value = values[index]
		}

		return nil
	})

	return w.load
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
	if err := contextEnded(ctx); err != nil {
		return nil, err
	}

	factID := resource.name + "." + entry.name
	needed := make([]*slot[checked], len(rows))
	keys, ids := factKeys(resource, entry, rows)
	asking := &wanted[checked]{load: nil, ids: nil, keys: nil, slots: nil}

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
				asking.add(byKey, ids[index], keys[index], loading)
			}
		}

		needed[index] = loading
	}

	started := asking.start(ctx, factID, func(ctx context.Context) ([]checked, error) {
		return g.answerFacts(ctx, factID, resource, entry, asking)
	})
	loads := join(needed)
	g.memo.mu.Unlock()

	return needed, g.memo.await(ctx, loads, started)
}

// answerFacts calls a row fact's loader with the keys asked for, and returns each one's value, in their order. Answers
// are matched to keys by the key each names, never by place: a value doesn't say whose it is.
func (g *Gate) answerFacts(ctx context.Context, factID string, resource *compiledResource, entry *tierEntry,
	asking *wanted[checked],
) ([]checked, error) {
	answers, err := g.sources.rowFact(resource.name, entry.name)(ctx, g.loaderContext(),
		keysGiven(entry.key, asking.keys))
	if err != nil {
		return nil, err
	}

	places := make(map[string]int, len(asking.ids))
	for place, keyID := range asking.ids {
		places[keyID] = place
	}

	values, answered := make([]checked, len(asking.ids)), make([]bool, len(asking.ids))

	// Reused for each answer, whose key is read and done with
	key, keyID := make([]any, len(entry.key)), make([]byte, 0, idBytes)

	for _, answer := range answers {
		if message := readKey(key, resource, entry.key, answer.Key); message != "" {
			return nil, loaderError(factID, "answered with a key whose %s", message)
		}

		keyID = appendID(keyID[:0], key)

		place, isAsked := places[string(keyID)]
		if !isAsked {
			return nil, loaderError(factID, "answered key %s, which it wasn't asked for", jsonText(keyMap(entry.key, key)))
		}

		if answered[place] {
			return nil, loaderError(factID, "answered key %s twice", jsonText(keyMap(entry.key, key)))
		}

		read, message := checkValue(entry.typ, answer.Value, true)
		if message != "" {
			return nil, loaderError(factID, "key %s: %s", jsonText(keyMap(entry.key, key)), message)
		}

		values[place], answered[place] = read, true
	}

	if place := slices.Index(answered, false); place >= 0 {
		return nil, loaderError(factID, "didn't answer key %s (nil is an answer; a missing one fails closed)",
			jsonText(keyMap(entry.key, asking.keys[place])))
	}

	return values, nil
}

// readKey reads the values of a key's columns, as rules read them, into values, and returns what is wrong with one of
// them, or "".
func readKey(values []any, resource *compiledResource, columns []string, key map[string]any) string {
	for index, column := range columns {
		value, present := key[column]

		read, message := checkValue(resource.columns[column], value, present)
		if message != "" {
			return column + " " + message
		}

		values[index] = read.value
	}

	return ""
}

// keyRef is a key to load a row by: its id and its columns' values as rules read them, in key order.
type keyRef struct {
	id     string
	values []any
}

// loadRows loads rows by key through the resource's loader, memoized for the gate: keys another call is loading are
// awaited, not asked again. It returns each key's row, nil when there is none.
func (g *Gate) loadRows(ctx context.Context, resource *compiledResource, keys []keyRef) (map[string]loadedRow, error) {
	if err := contextEnded(ctx); err != nil {
		return nil, err
	}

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

	started := asking.start(ctx, resource.name, func(ctx context.Context) ([]loadedRow, error) {
		return g.answerRows(ctx, resource, loader, asking)
	})
	loads := join(needed)
	g.memo.mu.Unlock()

	if err := g.memo.await(ctx, loads, started); err != nil {
		return nil, err
	}

	out := make(map[string]loadedRow, len(keys))
	for index, key := range keys {
		out[key.id] = needed[index].value
	}

	return out, nil
}

// unasked are the keys no call has asked for, each once, in order.
func unasked(byKey map[string]*slot[loadedRow], keys []keyRef) *wanted[loadedRow] {
	out := &wanted[loadedRow]{load: nil, ids: nil, keys: nil, slots: nil}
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
	w.load = newLoad(func() { w.forget(byKey) })
	batch := make([]slot[T], len(w.ids))
	w.slots = make([]*slot[T], len(w.ids))

	for index, keyID := range w.ids {
		batch[index].load = w.load
		w.slots[index] = &batch[index]
		byKey[keyID] = &batch[index]
	}
}

func (g *Gate) answerRows(ctx context.Context, resource *compiledResource, loader RowLoader,
	asking *wanted[loadedRow],
) (
	[]loadedRow, error,
) {
	answers, err := loader(ctx, g.loaderContext(), keysGiven(resource.key, asking.keys))
	if err != nil {
		return nil, err
	}

	if len(answers) != len(asking.keys) {
		return nil, loaderError(resource.name, "returned %d rows for %d keys (nil is a key with no row)", len(answers),
			len(asking.keys))
	}

	rows := make([]loadedRow, len(answers))

	for index, answer := range answers {
		if answer == nil {
			continue
		}

		row := copyColumns(resource, answer)
		if keyIDOf(resource, row) != asking.ids[index] {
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
