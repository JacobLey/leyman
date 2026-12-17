package lamassutest

import (
	"context"
	"fmt"
	"slices"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// defaultBatchSize is how many candidates [CheckCandidates] asks for at a time when its BatchSize is zero.
const defaultBatchSize = 50

// CandidatesCheck is what [CheckCandidates] checks.
type CandidatesCheck struct {
	// Policy is the gate's policy, for the resource's key.
	Policy *lamassu.Policy
	// Gate is a gate for the principal to check for.
	Gate *lamassu.Gate
	// Resource is the resource's name.
	Resource string
	// Views are the views to check, as [lamassu.Gate.Scope] takes them.
	Views []string
	// Rows are every row of the resource, as the database the fetcher reads holds them.
	Rows []map[string]any
	// Fetch is the fetcher, returning rows or keys.
	Fetch lamassu.Fetcher
	// BatchSize is how many candidates to ask for at a time: zero for 50.
	BatchSize int
	// MayReturnMore is set for a fetcher that may return rows an exact scope rules out, such as one that ignores it.
	MayReturnMore bool
}

// CheckCandidates checks a candidate fetcher against the gate (SPEC.md section 7.7). Fetched to its end, each batch
// after the key of the last candidate before it as a page fetches, it must return every row of Rows the gate allows
// for all the views, and, when the scope is exact and MayReturnMore isn't set, no other. It must also keep the
// contract a page holds it to: no batch longer than asked for, no key twice, and an end (a batch shorter than asked
// for) within the batches Rows fill. A candidate, a row or a key, is known by its key columns only: the rows the gate
// decides are those of Rows, so a key fetcher's keys aren't loaded.
func CheckCandidates(ctx context.Context, check CandidatesCheck) error {
	batchSize, err := check.batchSize()
	if err != nil {
		return err
	}

	key, err := keyColumns(check.Policy, "CheckCandidates", check.Resource)
	if err != nil {
		return err
	}

	scope, err := check.Gate.Scope(ctx, check.Resource, check.Views)
	if err != nil {
		return fmt.Errorf("lamassutest: deriving the scope of %s: %w", check.Resource, err)
	}

	heading := "The candidate fetcher of " + check.Resource + " disagrees with the gate"
	walk := &candidateWalk{
		check: &check, key: key, batchSize: batchSize, after: nil, failures: []string{}, fetched: []string{},
	}

	// No table holds more batches than its rows fill, so a fetcher still going after that never ends
	for range len(check.Rows)/batchSize + 1 {
		isLast, err := walk.next(ctx, scope)
		if err != nil {
			return err
		}

		if isLast {
			return walk.compare(ctx, heading, scope.Exact)
		}
	}

	walk.failures = append(walk.failures, fmt.Sprintf("returned more batches of %d than %d rows fill", batchSize,
		len(check.Rows)))

	return report(heading, walk.failures)
}

func (c *CandidatesCheck) batchSize() (int, error) {
	if err := needGate(c.Gate, "CheckCandidates"); err != nil {
		return 0, err
	}

	if c.Fetch == nil {
		return 0, usage("CheckCandidates needs a fetcher")
	}

	if c.BatchSize < 0 {
		return 0, usage("BatchSize must be positive, or zero for %d", defaultBatchSize)
	}

	if c.BatchSize == 0 {
		return defaultBatchSize, nil
	}

	return c.BatchSize, nil
}

// candidateWalk is a fetcher walked to its end: the ids of the candidates it returned, in order, and what it broke.
type candidateWalk struct {
	check     *CandidatesCheck
	key       []string
	batchSize int
	after     map[string]any
	failures  []string
	fetched   []string
}

// next fetches the batch after the last candidate, and reports whether it was the last: shorter than asked for.
func (w *candidateWalk) next(ctx context.Context, scope lamassu.Scope) (bool, error) {
	request := lamassu.CandidateRequest{
		After: w.after, Limit: w.batchSize, Scope: scope, Order: []lamassu.PageOrder{},
	}

	answer, err := w.check.Fetch(ctx, request)
	if err != nil {
		return false, fmt.Errorf("lamassutest: fetching candidates of %s: %w", w.check.Resource, err)
	}

	candidates, isRows := answer.Rows()
	if !isRows {
		candidates, _ = answer.Keys()
	}

	if len(candidates) > w.batchSize {
		w.failures = append(w.failures, fmt.Sprintf("returned %d candidates, more than the %d asked for",
			len(candidates), w.batchSize))
	}

	for _, candidate := range candidates {
		key := keyOf(candidate, w.key)

		if id := textOf(key); slices.Contains(w.fetched, id) {
			w.failures = append(w.failures, "returned "+id+" again")
		} else {
			w.fetched = append(w.fetched, id)
		}

		w.after = key
	}

	return len(candidates) < w.batchSize, nil
}

// compare reports the rows the gate allows that the walk missed, and, for an exact scope, those it returned that the
// gate doesn't allow.
func (w *candidateWalk) compare(ctx context.Context, heading string, exact bool) error {
	rows, err := decide(ctx, w.check.Gate, w.check.Resource, w.key, w.check.Rows, w.check.Views)
	if err != nil {
		return err
	}

	allowed := allowedIDs(rows)

	for _, id := range allowed {
		if !slices.Contains(w.fetched, id) {
			w.failures = append(w.failures, "missed "+id+", which the gate allows")
		}
	}

	if exact && !w.check.MayReturnMore {
		for _, id := range w.fetched {
			if !slices.Contains(allowed, id) {
				w.failures = append(w.failures, "returned "+id+", which the exact scope rules out")
			}
		}
	}

	return report(heading, w.failures)
}

// ExactCountCheck is what [CheckExactCount] checks.
type ExactCountCheck struct {
	// Gate is a gate for the principal to check for.
	Gate *lamassu.Gate
	// Resource is the resource's name.
	Resource string
	// Views are the views to count.
	Views []string
	// Rows are every row of the resource, as the database the count reads holds them.
	Rows []map[string]any
	// Count is the count function, as [lamassu.Gate.CountExact] takes it.
	Count func(ctx context.Context, scope lamassu.Scope) (int, error)
}

// CheckExactCount checks a count function for an exact scope against the gate: through [lamassu.Gate.CountExact],
// it counts the rows of Rows the gate allows for all the views. A scope that isn't exact is CountExact's usage error.
func CheckExactCount(ctx context.Context, check ExactCountCheck) error {
	if err := needGate(check.Gate, "CheckExactCount"); err != nil {
		return err
	}

	if check.Count == nil {
		return usage("CheckExactCount needs a count function")
	}

	counted, err := check.Gate.CountExact(ctx, check.Resource, check.Views, check.Count)
	if err != nil {
		return fmt.Errorf("lamassutest: counting %s: %w", check.Resource, err)
	}

	rows, err := decide(ctx, check.Gate, check.Resource, nil, check.Rows, check.Views)
	if err != nil {
		return err
	}

	allowed := 0

	for _, row := range rows {
		if row.all() {
			allowed++
		}
	}

	failures := []string{}
	if counted != allowed {
		failures = append(failures, fmt.Sprintf("counted %d, and the gate allows %d", counted, allowed))
	}

	return report("The exact count of "+check.Resource+" disagrees with the gate", failures)
}

// ReferenceComparison is what [CompareWithReference] compares.
type ReferenceComparison struct {
	// Policy is the gate's policy, for the resource's key.
	Policy *lamassu.Policy
	// Gate is a gate for the principal the reference model judges for.
	Gate *lamassu.Gate
	// Resource is the resource's name.
	Resource string
	// Views are the views to compare, each on its own.
	Views []string
	// Rows are the rows to compare on.
	Rows []map[string]any
	// Reference is the reference model: a function, written apart from the policy, saying whether a row's view
	// should be allowed.
	Reference func(row map[string]any, view string) bool
}

// CompareWithReference compares the gate with a reference model: every row and view where the two decide differently
// is a failure, view by view, each in row order.
func CompareWithReference(ctx context.Context, comparison ReferenceComparison) error {
	if err := needGate(comparison.Gate, "CompareWithReference"); err != nil {
		return err
	}

	if comparison.Reference == nil {
		return usage("CompareWithReference needs a reference model")
	}

	key, err := keyColumns(comparison.Policy, "CompareWithReference", comparison.Resource)
	if err != nil {
		return err
	}

	rows, err := decide(ctx, comparison.Gate, comparison.Resource, key, comparison.Rows, comparison.Views)
	if err != nil {
		return err
	}

	failures := []string{}

	for index, view := range comparison.Views {
		for row, decision := range rows {
			isAllowed := decision.allowed[index]
			if isAllowed == comparison.Reference(comparison.Rows[row], view) {
				continue
			}

			verb := "denies"
			if isAllowed {
				verb = "allows"
			}

			failures = append(failures, fmt.Sprintf("%s %s: the gate %s it, the reference doesn't", decision.id, view,
				verb))
		}
	}

	return report("The gate disagrees with the reference model of "+comparison.Resource, failures)
}

// ImpliesCheck is what [CheckImplies] checks.
type ImpliesCheck struct {
	// Policy is the gate's policy, for the resource's key.
	Policy *lamassu.Policy
	// Gate is a gate for the principal to check for.
	Gate *lamassu.Gate
	// Resource is the resource's name.
	Resource string
	// Rows are the rows to check on.
	Rows []map[string]any
	// From is the view that implies.
	From string
	// To is the view implied.
	To string
}

// CheckImplies checks that one view implies another (body implies envelope, say): every row allowed From is allowed
// To. Each row allowed From and not To is a failure, once per key, in row order.
func CheckImplies(ctx context.Context, check ImpliesCheck) error {
	if err := needGate(check.Gate, "CheckImplies"); err != nil {
		return err
	}

	key, err := keyColumns(check.Policy, "CheckImplies", check.Resource)
	if err != nil {
		return err
	}

	// A view implies itself, and the gate takes a view only once
	views := []string{check.From}
	if check.To != check.From {
		views = append(views, check.To)
	}

	rows, err := decide(ctx, check.Gate, check.Resource, key, check.Rows, views)
	if err != nil {
		return err
	}

	failures := []string{}
	seen := []string{}

	for _, row := range rows {
		if row.allowed[0] && !row.allowed[len(views)-1] && !slices.Contains(seen, row.id) {
			seen = append(seen, row.id)
			failures = append(failures, fmt.Sprintf("%s is allowed %s but not %s", row.id, check.From, check.To))
		}
	}

	return report(fmt.Sprintf("%s.%s doesn't imply %s.%s", check.Resource, check.From, check.Resource, check.To),
		failures)
}
