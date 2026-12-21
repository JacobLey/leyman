package lamassu

import (
	"context"
	"slices"
	"strings"
)

// Deciding a write's checks (SPEC.md section 14.2).

// writeStep is one check of a write: a pair to decide, or a verdict known without deciding (a transition the table
// lacks).
type writeStep struct {
	check string
	pair  pair
	fixed *WriteVerdict
}

// writePlan is the checks of one row of a write, the optional views asked for, and the row as the write leaves it
// (nil for a delete), which later checks and the views returned read.
type writePlan struct {
	steps    []writeStep
	optional []*compiledView
	after    *prepared
}

// writeEntry is a row of an approval: what the gate decided on, and what the caller gets back.
type writeEntry struct {
	// key is the row's key, as rules read it, in key order.
	key    []any
	before *prepared
	after  *prepared
	// set are, for an update, the positions in after of the columns it changes; nil for a create or delete.
	set []int
	// planner holds the views asked for, and allowed whether each was (nil when none was), which the row the caller
	// gets once the write is applied is built from.
	planner *planner
	allowed []bool
}

// output is the row the caller gets once the write is applied, as a read returns it: nil when no view was asked for.
func (e *writeEntry) output() map[string]any {
	if e.allowed == nil {
		return nil
	}

	return output(e.after, slices.Concat(e.planner.required, e.planner.optional), e.allowed, len(e.planner.required))
}

// setOf is the columns an update changes, as it leaves them, in a map of their own (nil for a create or delete).
func (e *writeEntry) setOf() map[string]any {
	if e.set == nil {
		return nil
	}

	out := make(map[string]any, len(e.set))
	for _, position := range e.set {
		out[e.after.layout.columns[position]] = cloneValue(e.after.snapshot[position])
	}

	return out
}

// heldWrite is what an approval holds: the rows the gate decided on.
type heldWrite struct {
	resource *compiledResource
	op       *compiledOp
	isMany   bool
	entries  []*writeEntry
}

// writeRow is a row of a write to decide: its key, the row as it is (nil for a new row or a key with no row), and its
// plan once it is new or a target (nil for a key with no row).
type writeRow struct {
	key    []any
	before *prepared
	plan   func(before *prepared) *writePlan
}

// rowDecision is how a row of a write was decided: not found (with the target view's verdict when the row exists but
// isn't a target), or the checks that denied it and its entry.
type rowDecision struct {
	found  bool
	target *WriteVerdict
	denied []WriteVerdict
	entry  *writeEntry
}

// decidedPlan is a plan's denied checks, and whether each view the caller gets back was allowed, required ones first
// (nil when no view was asked for).
type decidedPlan struct {
	denied  []WriteVerdict
	allowed []bool
}

// ruleStep is a check of a rule set on a row. The rule set is decided as a view: its id is the op's, which a scope
// lists, and its name the check's.
func ruleStep(resource *compiledResource, op *compiledOp, check string, row *prepared, set *compiledRuleSet) writeStep {
	return writeStep{check: check, fixed: nil, pair: pair{row: row, view: &compiledView{
		resource: resource.name, name: check, id: op.id, columns: nil, allow: set.allow, deny: set.deny, boundary: nil,
	}}}
}

func viewStep(check string, row *prepared, view *compiledView) writeStep {
	return writeStep{check: check, pair: pair{row: row, view: view}, fixed: nil}
}

func writeVerdictOf(verdict Verdict, op *compiledOp, check string) WriteVerdict {
	return WriteVerdict{
		Resource: verdict.Resource, Key: verdict.Key, Op: op.name, Check: check, Decision: DecisionDeny,
		DecidedBy: verdict.DecidedBy, Definite: verdict.Definite, Tier: verdict.Tier, Rules: verdict.Rules,
		Reasons: verdict.Reasons,
	}
}

// planner plans the checks of a request's rows.
type planner struct {
	resource *compiledResource
	writes   *compiledWrites
	required []*compiledView
	optional []*compiledView
}

// afterSteps are the checks every write leaving a row ends with: the view the writer must still read, then the views
// asked for.
func (p *planner) afterSteps(op *compiledOp, after *prepared) []writeStep {
	steps := []writeStep{}

	if op.keepsVisible != nil {
		steps = append(steps, viewStep("after:"+op.keepsVisible.name, after, op.keepsVisible))
	}

	for _, view := range p.required {
		steps = append(steps, viewStep("view:"+view.name, after, view))
	}

	return steps
}

// referenceSteps are the checks of each column written that references a row, by name: a null reference points at no
// row, so there is nothing to check.
func (p *planner) referenceSteps(op *compiledOp, after *prepared, isWritten func(column string) bool) []writeStep {
	steps := []writeStep{}

	for _, reference := range p.writes.references {
		if isWritten(reference.column) && after.value(reference.column) != nil {
			steps = append(steps, ruleStep(p.resource, op, "reference:"+reference.column, after, reference.set))
		}
	}

	return steps
}

func (p *planner) create(row *prepared) *writePlan {
	op := p.writes.ops[keyCreate]
	steps := []writeStep{ruleStep(p.resource, op, keyCreate, row, p.writes.create)}
	steps = append(steps, p.referenceSteps(op, row, func(string) bool { return true })...)

	return &writePlan{steps: append(steps, p.afterSteps(op, row)...), optional: p.optional, after: row}
}

func (p *planner) remove(before *prepared) *writePlan {
	return &writePlan{
		steps:    []writeStep{ruleStep(p.resource, p.writes.ops[keyDelete], keyDelete, before, p.writes.remove)},
		optional: nil, after: nil,
	}
}

// update plans an update's checks: its rule set, then each group it changes in name order, each reference it changes,
// the view the writer must still read, and the views asked for. The rules that see the change read the row as it is,
// and `after` the row as the update leaves it; enter rules and references read the row as it is left.
func (p *planner) update(writeOp *compiledOp, before, after *prepared) *writePlan {
	change := &prepared{
		layout: before.layout, values: before.values, snapshot: before.snapshot, keyID: before.keyID, after: after.values,
	}
	isChanged := func(column string) bool { return !sameValue(before.value(column), after.value(column)) }
	steps := []writeStep{ruleStep(p.resource, writeOp, keyUpdate, change, p.writes.update)}

	for _, group := range writeOp.groups {
		if !slices.ContainsFunc(group.columns, isChanged) {
			continue
		}

		steps = append(steps, p.groupSteps(writeOp, group, change, after)...)
	}

	steps = append(steps, p.referenceSteps(writeOp, after, isChanged)...)

	return &writePlan{steps: append(steps, p.afterSteps(writeOp, after)...), optional: p.optional, after: after}
}

func (p *planner) groupSteps(writeOp *compiledOp, group *compiledGroup, change, after *prepared) []writeStep {
	switch group.kind {
	case moveGroup:
		return []writeStep{
			ruleStep(p.resource, writeOp, "leave:"+group.name, change, group.leave),
			ruleStep(p.resource, writeOp, "enter:"+group.name, after, group.enter),
		}
	case transitionGroup:
		column := group.columns[0]
		check := "transition:" + group.name

		if set, ok := group.pairs[idOf([]any{change.value(column), after.value(column)})]; ok {
			return []writeStep{ruleStep(p.resource, writeOp, check, change, set)}
		}

		return []writeStep{{check: check, pair: pair{row: nil, view: nil}, fixed: &WriteVerdict{
			Resource: p.resource.name, Key: change.key(), Op: writeOp.name, Check: check, Decision: DecisionDeny,
			DecidedBy: DecidedBy{Kind: DecidedByNoTransition, Rule: ""}, Definite: true, Tier: 0, Rules: []RuleOutcome{},
			Reasons: []string{},
		}}}
	case plainGroup:
	}

	return []writeStep{ruleStep(p.resource, writeOp, "group:"+group.name, change, group.rules)}
}

// pairs are what a plan decides: each check that isn't fixed, then each optional view.
func (p *writePlan) pairs() []pair {
	pairs := []pair{}

	for _, step := range p.steps {
		if step.fixed == nil {
			pairs = append(pairs, step.pair)
		}
	}

	for _, view := range p.optional {
		pairs = append(pairs, pair{row: p.after, view: view})
	}

	return pairs
}

// decided is a plan's outcome from the units of its pairs.
func (p *writePlan) decided(units []*unit, writeOp *compiledOp) decidedPlan {
	denied, allowed := []WriteVerdict{}, []bool{}
	taken := 0

	for _, step := range p.steps {
		if step.fixed != nil {
			denied = append(denied, *step.fixed)

			continue
		}

		decided := units[taken]
		taken++

		if strings.HasPrefix(step.check, "view:") {
			allowed = append(allowed, decided.decided.decision == DecisionAllow)
		}

		if decided.decided.decision != DecisionAllow {
			denied = append(denied, writeVerdictOf(decided.verdict(), writeOp, step.check))
		}
	}

	if len(allowed) == 0 {
		return decidedPlan{denied: denied, allowed: nil}
	}

	// The views asked for, then the optional ones
	for _, decided := range units[taken:] {
		allowed = append(allowed, decided.decided.decision == DecisionAllow)
	}

	return decidedPlan{denied: denied, allowed: allowed}
}

// decidePlans decides the plans of a write's rows in one batch.
func (g *Gate) decidePlans(ctx context.Context, current *call, resource *compiledResource, writeOp *compiledOp,
	plans []*writePlan,
) ([]decidedPlan, error) {
	pairs, counts := []pair{}, make([]int, len(plans))

	for index, plan := range plans {
		planned := plan.pairs()
		pairs, counts[index] = append(pairs, planned...), len(planned)
	}

	units, err := g.run(ctx, resource, pairs, modeNormal, current, false)
	if err != nil {
		return nil, err
	}

	out := make([]decidedPlan, len(plans))

	for index, plan := range plans {
		out[index], units = plan.decided(units[:counts[index]], writeOp), units[counts[index]:]
	}

	return out, nil
}

// decideRows decides a write of rows already checked and loaded: the target view of each existing row, then the plans
// of the new rows and the targets, so a row that isn't a target loads nothing its write rules read.
func (g *Gate) decideRows(ctx context.Context, current *call, planner *planner, writeOp *compiledOp, rows []writeRow,
	patch map[string]any,
) ([]rowDecision, error) {
	units, err := g.run(ctx, planner.resource, targetPairs(rows, planner.writes.target), modeNormal, current, false)
	if err != nil {
		return nil, err
	}

	out := make([]rowDecision, len(rows))
	plans := []*writePlan{}
	taken := 0

	for index, row := range rows {
		if row.before != nil {
			target := units[taken]
			taken++

			if target.decided.decision != DecisionAllow {
				verdict := writeVerdictOf(target.verdict(), writeOp, "target")
				out[index].target = &verdict

				continue
			}
		}

		if plan := row.plan(row.before); plan != nil {
			out[index].found = true
			out[index].entry = &writeEntry{
				key: row.key, before: row.before, after: plan.after, set: changedColumns(row.before, plan.after, patch),
				planner: planner, allowed: nil,
			}
			plans = append(plans, plan)
		}
	}

	decided, err := g.decidePlans(ctx, current, planner.resource, writeOp, plans)
	if err != nil {
		return nil, err
	}

	taken = 0

	for index := range out {
		if out[index].found {
			out[index].denied = decided[taken].denied
			out[index].entry.allowed = decided[taken].allowed
			taken++
		}
	}

	return out, nil
}

// targetPairs are the rows that exist, each with the target view.
func targetPairs(rows []writeRow, target *compiledView) []pair {
	pairs := []pair{}

	for _, row := range rows {
		if row.before != nil {
			pairs = append(pairs, pair{row: row.before, view: target})
		}
	}

	return pairs
}

// changedColumns are, for an update, the positions in the row it leaves of the patch's columns it changes, in order;
// nil without a patch.
func changedColumns(before, after *prepared, patch map[string]any) []int {
	if patch == nil {
		return nil
	}

	set := []int{}

	for position, column := range after.layout.columns {
		if _, ok := patch[column]; ok && !sameValue(before.value(column), after.values[position]) {
			set = append(set, position)
		}
	}

	return set
}
