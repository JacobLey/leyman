package lamassu

import (
	"context"
	"slices"
	"strconv"
)

// Deciding rows and views in tiers (SPEC.md sections 7.4 and 8).

// layout is the columns a call reads from its rows, in the order it reads them, shared by every row prepared for the
// call: a prepared row holds its columns' values in this order, and a map is built from it only where a row or key
// leaves the gate.
type layout struct {
	resource *compiledResource
	columns  []string
	// at is, by a column's index in the resource, its position in columns, or -1 when the call doesn't read it.
	at []int
	// keyAt are the key columns' positions, in key order: every layout holds the key. keyFirst is a layout that starts
	// with the key, in key order.
	keyAt    []int
	keyFirst bool
}

// newLayout is the layout of some of a resource's columns, each once, the key among them.
func newLayout(resource *compiledResource, columns []string) *layout {
	positions := make([]int, len(resource.columnNames))
	for index := range positions {
		positions[index] = -1
	}

	for position, column := range columns {
		positions[resource.index[column]] = position
	}

	keyAt := make([]int, len(resource.key))
	keyFirst := true

	for index, column := range resource.key {
		keyAt[index] = positions[resource.index[column]]
		keyFirst = keyFirst && keyAt[index] == index
	}

	return &layout{resource: resource, columns: columns, at: positions, keyAt: keyAt, keyFirst: keyFirst}
}

// position is a column's position in the layout, or -1 when the call doesn't read it.
func (l *layout) position(column string) int {
	return l.at[l.resource.index[column]]
}

// valueAt is the value at a position of a row's values: null for a column the call doesn't read, as a map without it
// reads.
func valueAt(values []any, position int) any {
	if position < 0 || position >= len(values) {
		return nil
	}

	return values[position]
}

// prepared is a row as a call read it, in the call's layout: the columns it needs as rules read them, the same columns
// as given (for code rules and the rows it returns), and its key's id.
type prepared struct {
	layout   *layout
	values   []any
	snapshot []any
	keyID    string
	// after are, for the rules of an update that see the change, the columns as the update leaves them, in the row's
	// layout: both rows of an update hold every column.
	after []any
}

// value is what rules read of a column.
func (r *prepared) value(column string) any {
	return valueAt(r.values, r.layout.position(column))
}

// valuesOf are what rules read of some columns, in order.
func (r *prepared) valuesOf(columns []string) []any {
	out := make([]any, len(columns))
	for index, column := range columns {
		out[index] = r.value(column)
	}

	return out
}

// keyValues are the key's columns as rules read them, in key order, never to be changed: they may be the row's own.
func (r *prepared) keyValues() []any {
	if r.layout.keyFirst {
		return r.values[:len(r.layout.keyAt):len(r.layout.keyAt)]
	}

	out := make([]any, len(r.layout.keyAt))
	for index, position := range r.layout.keyAt {
		out[index] = r.values[position]
	}

	return out
}

// key is the row's key, as rules read it, in a map of its own.
func (r *prepared) key() map[string]any {
	return keyMap(r.layout.resource.key, r.keyValues())
}

// pick is some columns of the row as given, in a map of its own.
func (r *prepared) pick(columns []string) map[string]any {
	out := make(map[string]any, len(columns))
	for _, column := range columns {
		out[column] = valueAt(r.snapshot, r.layout.position(column))
	}

	return out
}

// keyMap is a map of columns to their values, in order: a key, or a position.
func keyMap(columns []string, values []any) map[string]any {
	out := make(map[string]any, len(columns))
	for index, column := range columns {
		out[column] = values[index]
	}

	return out
}

// failure builds the error for a bad column of a row: a row error for rows handed in, a loader error for loaded rows,
// a usage error for keys handed in.
type failure func(column, message string) error

func rowFailure(resource string) failure {
	return func(column, message string) error {
		return rowError(resource, column, message)
	}
}

func loaderFailure(resource string) failure {
	return func(column, message string) error {
		return loaderError(resource, "%s %s", column, message)
	}
}

func keyFailure(column, message string) error {
	return usageError("key %s %s", column, message)
}

// prepare reads the columns of a layout from a row, each once and in order, checking each against its declared type.
func prepare(rowLayout *layout, row map[string]any, fail failure) (*prepared, error) {
	if row == nil {
		return nil, fail("*", "must be an object, not nil")
	}

	return prepareFrom(rowLayout, func(column string) (any, bool) {
		value, present := row[column]

		return value, present
	}, fail)
}

// prepareLoaded reads the columns of a layout from a loaded row, as prepare does, each at fault a loader error.
func prepareLoaded(rowLayout *layout, row loadedRow) (*prepared, error) {
	resource := rowLayout.resource

	return prepareFrom(rowLayout, func(column string) (any, bool) {
		return row.column(resource, column)
	}, loaderFailure(resource.name))
}

// prepareFrom reads the columns of a layout through a function of a column's value and whether the row has it.
func prepareFrom(rowLayout *layout, valueOf func(column string) (any, bool), fail failure) (*prepared, error) {
	// The values and the snapshot share one allocation
	count := len(rowLayout.columns)
	both := make([]any, count+count)
	out := &prepared{layout: rowLayout, values: both[:count:count], snapshot: both[count:], keyID: "", after: nil}

	for position, column := range rowLayout.columns {
		value, present := valueOf(column)

		read, message := checkValue(rowLayout.resource.columns[column], value, present)
		if message != "" {
			return nil, fail(column, message)
		}

		out.values[position] = read.value
		out.snapshot[position] = read.raw
	}

	out.keyID = idOf(out.keyValues())

	return out, nil
}

// mode is how a call evaluates: normal stops at the first decision, explain evaluates every rule, and copy runs only
// copy-safe rules.
type mode uint8

const (
	modeNormal mode = iota
	modeExplain
	modeCopy
)

// columnsFor are the columns deciding some views reads from a row: the key, then the columns of every deny, allow and
// boundary rule of the views (whoever asks, so a row that works for one principal works for every one), including those
// of views of the same row they delegate to.
func columnsFor(resource *compiledResource, views []*compiledView, evaluation mode) *orderedSet {
	columns := newOrderedSet()
	for _, column := range resource.key {
		columns.add(column)
	}

	for _, view := range views {
		for _, rule := range slices.Concat(view.deny, view.allow, view.boundary) {
			if evaluation != modeCopy || rule.copySafe {
				addRuleColumns(resource, rule, columns)
			}
		}
	}

	return columns
}

// addRuleColumns adds the columns a rule reads, and those of the views of the same row it delegates to.
func addRuleColumns(resource *compiledResource, rule *compiledRule, columns *orderedSet) {
	for _, column := range rule.columns {
		columns.add(column)
	}

	for _, tier := range rule.tiers {
		entry := resource.tiers[tier-1]
		if entry.kind != TierVisible || !entry.self {
			continue
		}

		for _, column := range columnsFor(resource, []*compiledView{resource.views[entry.view]}, modeNormal).items {
			columns.add(column)
		}
	}
}

type ruleState struct {
	rule      *compiledRule
	value     partial
	outcome   Outcome
	missing   []string
	causes    cause
	evaluated bool
}

type decision struct {
	decision  Decision
	decidedBy DecidedBy
	definite  bool
	tier      int
}

type unit struct {
	row         *prepared
	view        *compiledView
	denies      []*ruleState
	allows      []*ruleState
	unsafeDeny  bool
	unsafeAllow bool
	allowHeld   *ruleState
	// decided is the unit's decision, once made: every unit a run returns has one.
	decided *decision
	// resource is the name of the resource the row is of, for its verdict.
	resource string
}

type pair struct {
	row  *prepared
	view *compiledView
}

// call is one public call: the rules it plays, and the code rules it ran, for the audit.
type call struct {
	play play
	code []*codeUse
}

type codeUse struct {
	resource string
	rule     string
	keys     []map[string]any
	seen     map[string]bool
}

func (c *call) ran(code *compiledCode, row *prepared) {
	index := slices.IndexFunc(c.code, func(use *codeUse) bool {
		return use.resource == code.resource && use.rule == code.name
	})
	if index < 0 {
		index = len(c.code)
		c.code = append(c.code, &codeUse{resource: code.resource, rule: code.name, keys: nil, seen: map[string]bool{}})
	}

	use := c.code[index]
	if !use.seen[row.keyID] {
		use.seen[row.keyID] = true
		use.keys = append(use.keys, row.key())
	}
}

// audited runs a call's evaluation, then audits the code rules it ran, however it ended: with an error, a context that
// ended or a panic, which goes on afterwards. The sink's own error wins over the evaluation's.
func (g *Gate) audited(ctx context.Context, current *call, evaluate func() error) (err error) {
	defer func() {
		if failed := g.flush(context.WithoutCancel(ctx), current); failed != nil {
			err = failed
		}
	}()

	return evaluate()
}

// flush writes a call's code-rule entries to the audit sink, one at a time, in the order each first ran.
func (g *Gate) flush(ctx context.Context, done *call) error {
	for _, use := range done.code {
		entry := g.entry(AuditCodeRule)
		entry.Resource, entry.Rule, entry.Keys = use.resource, use.rule, use.keys

		if err := g.audit(ctx, entry); err != nil {
			return err
		}
	}

	return nil
}

// rowSlots are the memo's slots of a row fact for the rows that needed it, each settled: position is each row's in
// slots.
type rowSlots struct {
	position map[*prepared]int
	slots    []*slot[checked]
}

// evaluation evaluates rows of one resource for some views, in tiers.
type evaluation struct {
	gate     *Gate
	resource *compiledResource
	mode     mode
	call     *call
	settling bool
	tier     int
	// selfVisible are self-delegation standings, by tier and row.
	selfVisible map[int]map[*prepared]partial
	// rowFacts are the row facts loaded, by tier: a rule reads one here without the memo's lock or its key's id.
	rowFacts []rowSlots
	// tiers holds each tier at its own index, so a value waiting on one tier needs no slice of its own.
	tiers []int
}

// waitingOn is waiting on one tier, with deps that no one appends to: a slice of tiers with no room after it.
func (e *evaluation) waitingOn(tier int) partial {
	return waitingOn(e.tiers[tier : tier+1 : tier+1]...)
}

// newStates are the states of some rules before any is evaluated, appended to states, whose allocation they share when
// it has room for them: in copy mode, a rule that isn't copy-safe needs a fresh row.
func newStates(states *[]ruleState, rules []*compiledRule, evaluation mode) []*ruleState {
	out := make([]*ruleState, len(rules))

	for index, rule := range rules {
		*states = append(*states, ruleState{
			rule: rule, value: boolean(false), outcome: "", missing: nil, causes: 0, evaluated: false,
		})
		out[index] = &(*states)[len(*states)-1]

		if evaluation == modeCopy && !rule.copySafe {
			out[index].outcome = OutcomeNeedsFreshRow
		}
	}

	return out
}

func anyUnsafe(rules []*compiledRule) bool {
	return slices.ContainsFunc(rules, func(rule *compiledRule) bool { return !rule.copySafe })
}

func newEvaluation(gate *Gate, resource *compiledResource, evaluating mode, current *call, settling bool) *evaluation {
	tiers := make([]int, len(resource.tiers)+1)
	for tier := range tiers {
		tiers[tier] = tier
	}

	return &evaluation{
		gate: gate, resource: resource, mode: evaluating, call: current, settling: settling, tier: 0,
		selfVisible: map[int]map[*prepared]partial{}, rowFacts: make([]rowSlots, len(tiers)), tiers: tiers,
	}
}

// run decides each pair (SPEC.md section 7.4), returning the units in the order of the pairs.
func (g *Gate) run(ctx context.Context, resource *compiledResource, pairs []pair, evaluating mode, current *call,
	settling bool,
) ([]*unit, error) {
	state := newEvaluation(g, resource, evaluating, current, settling)
	units := make([]*unit, len(pairs))
	active := []*unit{}

	// Every unit of the run, and every rule state, in an allocation of each
	count := 0
	for _, decided := range pairs {
		count += len(decided.view.deny) + len(decided.view.inPlay(current.play))
	}

	made, states := make([]unit, len(pairs)), make([]ruleState, 0, count)

	for index, decided := range pairs {
		rules := decided.view.inPlay(current.play)
		decidedUnit := &made[index]
		*decidedUnit = unit{
			row: decided.row, view: decided.view, denies: newStates(&states, decided.view.deny, evaluating),
			allows: newStates(&states, rules, evaluating), unsafeDeny: evaluating == modeCopy && anyUnsafe(decided.view.deny),
			unsafeAllow: evaluating == modeCopy && anyUnsafe(rules), allowHeld: nil, decided: nil, resource: resource.name,
		}

		units[index] = decidedUnit

		if !g.inScope(decided.view.id) {
			decidedUnit.decided = &decision{
				decision: DecisionDeny, decidedBy: DecidedBy{Kind: DecidedByOutsideScope, Rule: ""}, definite: false,
				tier: 0,
			}

			for _, rule := range slices.Concat(decidedUnit.denies, decidedUnit.allows) {
				rule.outcome = OutcomeOutsideScope
			}

			continue
		}

		active = append(active, decidedUnit)
	}

	if err := state.loop(ctx, active); err != nil {
		return nil, err
	}

	return units, nil
}

// loop steps every active unit at tier 0, then for each tier loads it for the rows that need it and steps the units
// that still have a relevant rule, until none has.
func (e *evaluation) loop(ctx context.Context, active []*unit) error {
	if err := e.stepAll(active); err != nil {
		return err
	}

	open := e.stillOpen(active)
	for e.tier = 1; e.tier <= len(e.resource.tiers) && len(open) > 0; e.tier++ {
		entry := e.resource.tiers[e.tier-1]

		if needing, position := e.needing(open); len(needing) > 0 &&
			e.gate.sources.isProvided(e.resource.name, entry) {
			if err := e.load(ctx, entry, needing, position); err != nil {
				return err
			}
		}

		if err := e.stepAll(open); err != nil {
			return err
		}

		open = e.stillOpen(open)
	}

	return nil
}

func (e *evaluation) stepAll(units []*unit) error {
	for _, current := range units {
		if err := e.step(current); err != nil {
			return err
		}
	}

	return nil
}

// needing are the rows of units with a relevant rule waiting on this tier, each once, in order, and each one's position
// among them.
func (e *evaluation) needing(open []*unit) ([]*prepared, map[*prepared]int) {
	needing := []*prepared{}
	position := map[*prepared]int{}

	for _, current := range open {
		if !e.hasRelevant(current, true) {
			continue
		}

		if _, seen := position[current.row]; !seen {
			position[current.row] = len(needing)
			needing = append(needing, current.row)
		}
	}

	return needing, position
}

// stillOpen are the units with a relevant rule, in order, kept in the slice handed in: the loop never reads the units
// it hands in again.
func (e *evaluation) stillOpen(units []*unit) []*unit {
	return slices.DeleteFunc(units, func(current *unit) bool { return !e.hasRelevant(current, false) })
}

// isUnsettled is a delegation's unit, denied on unknowns, not yet known to be definitely denied: it keeps being
// evaluated, since `visible` reads the difference.
func (e *evaluation) isUnsettled(current *unit) bool {
	return e.settling && current.decided != nil && current.decided.decision == DecisionDeny &&
		!current.decided.definite
}

// isRefutable is a unit whose rules in play could all still be definitely false, which would make a denial
// definite.
func (e *evaluation) isRefutable(current *unit) bool {
	return e.call.play != playUnbounded && !slices.ContainsFunc(current.allows, func(rule *ruleState) bool {
		return rule.outcome != "" && rule.outcome != OutcomeNo
	})
}

// hasRelevant reports whether a unit has a relevant rule: one without an outcome, among its deny rules while it can
// still be decided or settled, and its rules in play while one could still hold, or (settling) all could be `no`.
// With waiting, only a relevant rule waiting on this tier counts.
func (e *evaluation) hasRelevant(current *unit, waiting bool) bool {
	allows := e.mode == modeExplain

	switch {
	case allows:
	case current.decided == nil:
		allows = current.allowHeld == nil
	case e.isUnsettled(current):
		allows = e.isRefutable(current)
	default:
		return false
	}

	return e.hasPending(current.denies, waiting) || (allows && e.hasPending(current.allows, waiting))
}

// hasPending reports whether a rule has no outcome yet, and with waiting, waits on this tier.
func (e *evaluation) hasPending(rules []*ruleState, waiting bool) bool {
	for _, rule := range rules {
		if rule.outcome == "" && (!waiting || (rule.evaluated && rule.value.waitsOn(e.tier))) {
			return true
		}
	}

	return false
}

// isNullTarget reports whether a delegation points to no row from a row: a via value is null.
func isNullTarget(entry *tierEntry, row *prepared) bool {
	for _, column := range entry.via {
		if row.value(column) == nil {
			return true
		}
	}

	return false
}

// targetKey is the key a delegation points to from a row whose via values aren't null.
func (e *evaluation) targetKey(entry *tierEntry, row *prepared) keyRef {
	values := row.valuesOf(entry.via)

	return keyRef{id: idOf(values), values: values}
}

func loadedFact(value, raw any) fact {
	return fact{state: factLoaded, value: value, raw: raw, unknown: boolean(false)}
}

func pendingFact() fact {
	return fact{state: factPending, value: nil, raw: nil, unknown: boolean(false)}
}

func unknownFact(unknown partial) fact {
	return fact{state: factUnknown, value: nil, raw: nil, unknown: unknown}
}

func standingFact(standing partial, ok bool) fact {
	if !ok {
		return pendingFact()
	}

	if standing.kind == valueUnknown {
		return unknownFact(standing)
	}

	return loadedFact(standing.kind == valueTrue, standing.kind == valueTrue)
}

func slotFact(loaded *slot[checked]) fact {
	if loaded == nil || !loaded.settled() {
		return pendingFact()
	}

	return loadedFact(loaded.value.value, loaded.value.raw)
}

// factOf is a tier's value for a row (SPEC.md section 6). What needs no load holds at every tier: a null via value,
// a view outside scope, a missing source.
func (e *evaluation) factOf(row *prepared, tier int) fact {
	entry := e.resource.tiers[tier-1]

	if entry.kind == TierVisible {
		if isNullTarget(entry, row) {
			return loadedFact(false, false)
		}

		if !e.gate.inScope(entry.viewID()) {
			return unknownFact(unknownOf(causeOutsideScope))
		}
	}

	if !e.gate.sources.isProvided(e.resource.name, entry) {
		return unknownFact(unknownOf(causeMissingSource, tier))
	}

	if tier > e.tier {
		return pendingFact()
	}

	if position, ok := e.rowFacts[tier].position[row]; ok {
		loaded := e.rowFacts[tier].slots[position].value

		return loadedFact(loaded.value, loaded.raw)
	}

	return e.memoized(row, tier)
}

// memoized is a tier's value for a row as the gate's memo, or for a self-delegation the evaluation, holds it: pending
// when it doesn't.
func (e *evaluation) memoized(row *prepared, tier int) fact {
	entry := e.resource.tiers[tier-1]
	memo := &e.gate.memo

	memo.mu.Lock()
	defer memo.mu.Unlock()

	switch entry.kind {
	case TierViewer:
		return slotFact(memo.viewer[entry.name])
	case TierRow:
		return slotFact(memo.facts[e.resource.name+"."+entry.name][idOf(row.valuesOf(entry.key))])
	case TierVisible:
	}

	if entry.self {
		standing, ok := e.selfVisible[tier][row]

		return standingFact(standing, ok)
	}

	standing, ok := memo.visible[e.visibleID(entry.viewID(), idOf(row.valuesOf(entry.via)))]

	return standingFact(standing, ok)
}

func (e *evaluation) visibleID(viewID, keyID string) string {
	return strconv.Itoa(int(e.call.play)) + ":" + viewID + ":" + keyID
}

// reevaluate evaluates a rule again with the facts now available, when it was never evaluated or it waits on this
// tier, and returns its outcome afterwards.
func (e *evaluation) reevaluate(rule *ruleState, rowEnv *env) (Outcome, error) {
	if rule.evaluated && !rule.value.waitsOn(e.tier) {
		return rule.outcome, nil
	}

	value, err := rowEnv.evaluate(rule.rule.condition)
	if err != nil {
		return "", err
	}

	rule.evaluated, rule.value = true, value

	switch value.kind {
	case valueTrue:
		rule.outcome = OutcomeAllow
		if rule.rule.kind == RuleDeny {
			rule.outcome = OutcomeDeny
		}
	case valueFalse:
		rule.outcome = OutcomeNo
	case valueUnknown:
		rule.outcome = OutcomeUnknown
		rule.causes = value.causes
		tiers := slices.Compact(slices.Sorted(slices.Values(value.missing)))

		rule.missing = make([]string, len(tiers))
		for index, tier := range tiers {
			rule.missing[index] = e.resource.tiers[tier-1].name
		}
	case valueWaiting:
	}

	return rule.outcome, nil
}

func (e *evaluation) allowed(current *unit) *decision {
	if current.unsafeDeny {
		return &decision{
			decision: DecisionRecheck, decidedBy: DecidedBy{Kind: DecidedByNeedsFreshRow, Rule: ""}, definite: false,
			tier: e.tier,
		}
	}

	decidedBy := DecidedBy{Kind: DecidedByUnboundedService, Rule: ""}
	if current.allowHeld != nil {
		decidedBy = DecidedBy{Kind: DecidedByKind(current.allowHeld.rule.kind), Rule: current.allowHeld.rule.name}
	}

	return &decision{decision: DecisionAllow, decidedBy: decidedBy, definite: true, tier: e.tier}
}

func withOutcome(rules []*ruleState, outcome Outcome) *ruleState {
	index := slices.IndexFunc(rules, func(rule *ruleState) bool { return rule.outcome == outcome })
	if index < 0 {
		return nil
	}

	return rules[index]
}

func (e *evaluation) stepDenies(current *unit, rowEnv *env) error {
	for _, rule := range current.denies {
		if rule.outcome == "" && (e.mode == modeExplain || current.decided == nil || e.isUnsettled(current)) {
			if _, err := e.reevaluate(rule, rowEnv); err != nil {
				return err
			}
		}
	}

	if current.decided != nil {
		return nil
	}

	// An unknown deny rule holds too; one that definitely holds names the decision when there is one
	held := withOutcome(current.denies, OutcomeDeny)
	if held == nil {
		held = withOutcome(current.denies, OutcomeUnknown)
	}

	if held != nil {
		current.decided = &decision{
			decision: DecisionDeny, decidedBy: DecidedBy{Kind: DecidedByDeny, Rule: held.rule.name},
			definite: held.outcome == OutcomeDeny, tier: e.tier,
		}
	}

	return nil
}

func (e *evaluation) stepAllows(current *unit, rowEnv *env) error {
	// Only while choosing does a rule that holds become the one that held; explain evaluates the rest anyway
	isChoosing := current.decided == nil && current.allowHeld == nil

	for _, rule := range current.allows {
		if rule.outcome != "" || !e.evaluatesAllow(current, isChoosing) {
			continue
		}

		outcome, err := e.reevaluate(rule, rowEnv)
		if err != nil {
			return err
		}

		if isChoosing && outcome == OutcomeAllow && current.allowHeld == nil {
			current.allowHeld = rule
		}
	}

	return nil
}

// evaluatesAllow reports whether a step evaluates the next rule in play without an outcome: in explain mode every
// one, while choosing each until one has held, and while settling each while every one is `no` or without one.
func (e *evaluation) evaluatesAllow(current *unit, isChoosing bool) bool {
	if e.mode == modeExplain || (isChoosing && current.allowHeld == nil) {
		return true
	}

	return e.isUnsettled(current) && e.isRefutable(current)
}

func everyOutcome(rules []*ruleState, test func(outcome Outcome) bool) bool {
	return !slices.ContainsFunc(rules, func(rule *ruleState) bool { return !test(rule.outcome) })
}

func (e *evaluation) step(current *unit) error {
	rowEnv := &env{evaluation: e, row: current.row, context: e.gate.ruleContext()}

	if err := e.stepDenies(current, rowEnv); err != nil {
		return err
	}

	if err := e.stepAllows(current, rowEnv); err != nil {
		return err
	}

	if current.decided != nil {
		e.settle(current)

		return nil
	}

	e.decideAfterRules(current)

	return nil
}

// settle makes a settling unit's denial definite once a deny rule has outcome `deny`, or (unless the principal is an
// unbounded service) every rule in play is `no`.
func (e *evaluation) settle(current *unit) {
	isNo := func(outcome Outcome) bool { return outcome == OutcomeNo }
	if e.isUnsettled(current) && (withOutcome(current.denies, OutcomeDeny) != nil ||
		(e.call.play != playUnbounded && everyOutcome(current.allows, isNo))) {
		current.decided.definite = true
	}
}

// decideAfterRules decides a unit no deny rule has denied (SPEC.md section 7.4, step 4).
func (e *evaluation) decideAfterRules(current *unit) {
	isPendingDeny := withOutcome(current.denies, "") != nil
	if e.call.play == playUnbounded || current.allowHeld != nil {
		if !isPendingDeny {
			current.decided = e.allowed(current)
		}

		return
	}

	if !everyOutcome(current.allows, func(outcome Outcome) bool { return outcome != "" }) {
		return
	}

	if !current.unsafeAllow {
		current.decided = &decision{
			decision: DecisionDeny, decidedBy: DecidedBy{Kind: DecidedByNoAllow, Rule: ""},
			definite: everyOutcome(current.allows, func(outcome Outcome) bool { return outcome == OutcomeNo }),
			tier:     e.tier,
		}
	} else if !isPendingDeny {
		current.decided = &decision{
			decision: DecisionRecheck, decidedBy: DecidedBy{Kind: DecidedByNeedsFreshRow, Rule: ""}, definite: false,
			tier: e.tier,
		}
	}
}

// standingOf is what a delegation reads of a decided unit: true when allowed, false when definitely denied, and
// otherwise unknown with the causes of its unknown rules.
func standingOf(current *unit) partial {
	if current.decided.decision == DecisionAllow {
		return boolean(true)
	}

	if current.decided.definite {
		return boolean(false)
	}

	causes := cause(0)
	for _, rule := range slices.Concat(current.denies, current.allows) {
		causes |= rule.causes
	}

	return unknownOf(causes)
}

// load loads a tier for the rows that need it. A delegation decides the target view in a nested evaluation: of the
// rows themselves for a self-delegation, or of the target rows loaded by key, recording each key's standing. position is
// each row's among rows.
func (e *evaluation) load(ctx context.Context, entry *tierEntry, rows []*prepared, position map[*prepared]int) error {
	if entry.kind == TierViewer {
		return e.gate.loadViewerFact(ctx, entry)
	}

	if entry.kind == TierRow {
		slots, err := e.gate.loadRowFact(ctx, e.resource, entry, rows)
		if err != nil {
			return err
		}

		e.rowFacts[e.tier] = rowSlots{position: position, slots: slots}

		return nil
	}

	target := e.gate.policy.resources[entry.resource]
	view := target.views[entry.view]

	if entry.self {
		return e.loadSelf(ctx, target, view, rows)
	}

	columns := newLayout(target, columnsFor(target, []*compiledView{view}, modeNormal).items)

	for {
		targets := e.claimTargets(entry, view, rows)

		if len(targets.keys) > 0 {
			if err := e.loadDelegation(ctx, target, view, columns, targets); err != nil {
				return err
			}
		}

		if len(targets.awaiting) == 0 {
			return nil
		}

		// A standing another call was deciding is memoized now, unless that call failed: then this one decides it
		if err := awaitStandings(ctx, targets.awaiting); err != nil {
			return err
		}
	}
}

// targets are the keys a delegation needs standings for that aren't memoized: those this call claimed and decides,
// each once, in the order first needed, and the claims of those another call is deciding, which this one awaits.
type targets struct {
	keys     []keyRef
	claims   []*deciding
	awaiting []*deciding
}

// claimTargets claims the keys some rows delegate to whose standing isn't memoized or being decided. Only rows
// waiting on the delegation are here, so their via values aren't null. A target whose standing another call recorded,
// or is deciding, isn't decided again, so its code rules don't run again (SPEC.md section 7.6).
func (e *evaluation) claimTargets(entry *tierEntry, view *compiledView, rows []*prepared) targets {
	out := targets{keys: []keyRef{}, claims: []*deciding{}, awaiting: []*deciding{}}
	seen := map[string]bool{}

	e.gate.memo.mu.Lock()
	defer e.gate.memo.mu.Unlock()

	for _, row := range rows {
		key := e.targetKey(entry, row)
		standingID := e.visibleID(view.id, key.id)

		if _, known := e.gate.memo.visible[standingID]; known || seen[standingID] {
			continue
		}

		seen[standingID] = true

		if claim, ok := e.gate.memo.deciding[standingID]; ok {
			out.awaiting = append(out.awaiting, claim)

			continue
		}

		claim := &deciding{id: standingID, done: make(chan struct{})}
		e.gate.memo.deciding[standingID] = claim

		out.keys = append(out.keys, key)
		out.claims = append(out.claims, claim)
	}

	return out
}

// loadDelegation loads the target rows by key, decides the view for those found in one nested evaluation, settling,
// and records each key's standing (false for a key with no row). It releases its claims however it ends, recording
// nothing when it fails, so a call awaiting one decides it itself, as a call made after the failure would.
func (e *evaluation) loadDelegation(ctx context.Context, target *compiledResource, view *compiledView,
	columns *layout, claimed targets,
) error {
	var standings map[string]partial

	defer func() { e.gate.memo.release(claimed.claims, standings) }()

	loaded, err := e.gate.loadRows(ctx, target, claimed.keys)
	if err != nil {
		return err
	}

	pairs := []pair{}
	found := []string{}

	for _, key := range claimed.keys {
		if row := loaded[key.id]; row != nil {
			targetRow, err := prepareLoaded(columns, row)
			if err != nil {
				return err
			}

			pairs = append(pairs, pair{row: targetRow, view: view})
			found = append(found, key.id)
		}
	}

	units, err := e.gate.run(ctx, target, pairs, modeNormal, e.call, true)
	if err != nil {
		return err
	}

	decided := make(map[string]partial, len(claimed.keys))
	for _, key := range claimed.keys {
		decided[e.visibleID(view.id, key.id)] = boolean(false)
	}

	for index, keyID := range found {
		decided[e.visibleID(view.id, keyID)] = standingOf(units[index])
	}

	standings = decided

	return nil
}

func (e *evaluation) loadSelf(ctx context.Context, target *compiledResource, view *compiledView, rows []*prepared,
) error {
	pairs := make([]pair, len(rows))

	// The row already holds, checked, every column the view's rules read (see columnsFor), and no rule of a view reads
	// the row after an update
	for index, row := range rows {
		pairs[index] = pair{row: &prepared{
			layout: row.layout, values: row.values, snapshot: row.snapshot, keyID: row.keyID, after: nil,
		}, view: view}
	}

	units, err := e.gate.run(ctx, target, pairs, modeNormal, e.call, true)
	if err != nil {
		return err
	}

	standings := make(map[*prepared]partial, len(rows))
	for index, row := range rows {
		standings[row] = standingOf(units[index])
	}

	e.selfVisible[e.tier] = standings

	return nil
}

func outcomeOf(rule *ruleState) RuleOutcome {
	out := RuleOutcome{
		Kind: rule.rule.kind, Rule: rule.rule.name, Outcome: rule.outcome, Causes: nil, MissingFacts: nil,
	}

	if rule.outcome == "" {
		out.Outcome = OutcomeNotEvaluated
	}

	if rule.outcome == OutcomeUnknown {
		out.Causes = rule.causes.names()

		if len(rule.missing) > 0 {
			out.MissingFacts = rule.missing
		}
	}

	return out
}

// reasonsOf is the deciding deny rule's reason, or for `no-allow` the reasons of the rules in play that have one,
// without duplicates, in order; otherwise none (SPEC.md section 8).
func reasonsOf(decided *decision, denies, allows []*ruleState) []string {
	reasons := []string{}

	if decided.decidedBy.Kind == DecidedByDeny {
		for _, rule := range denies {
			if rule.rule.name == decided.decidedBy.Rule && rule.rule.hasReason {
				reasons = append(reasons, rule.rule.reason)
			}
		}
	}

	if decided.decidedBy.Kind == DecidedByNoAllow {
		for _, rule := range allows {
			if rule.rule.hasReason && !slices.Contains(reasons, rule.rule.reason) {
				reasons = append(reasons, rule.rule.reason)
			}
		}
	}

	return reasons
}

// verdict is a decided unit's verdict (SPEC.md section 8), built only for the calls that return or read one.
func (u *unit) verdict() Verdict {
	return verdictOf(u.resource, u.row.key(), u.view.name, u.decided, u.denies, u.allows)
}

func verdictOf(resource string, key map[string]any, view string, decided *decision, denies, allows []*ruleState,
) Verdict {
	rules := make([]RuleOutcome, 0, len(denies)+len(allows))
	for _, rule := range slices.Concat(denies, allows) {
		rules = append(rules, outcomeOf(rule))
	}

	return Verdict{
		Resource: resource, Key: key, View: view, Decision: decided.decision, DecidedBy: decided.decidedBy,
		Definite: decided.definite, Tier: decided.tier, Rules: rules, Reasons: reasonsOf(decided, denies, allows),
	}
}
