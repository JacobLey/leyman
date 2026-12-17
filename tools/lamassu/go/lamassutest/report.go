package lamassutest

import (
	"context"
	"fmt"
	"slices"
	"strings"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// LabeledPrincipal is a principal, and the label of its column in an [AccessReport].
type LabeledPrincipal struct {
	Label     string
	Principal lamassu.Principal
}

// AccessReportOptions are what [AccessReport] reports.
type AccessReportOptions struct {
	// Policy is the policy whose gates are compared.
	Policy *lamassu.Policy
	// GateOptions are everything a gate needs but the principal, which must be left nil.
	GateOptions lamassu.GateOptions
	// Principals are the principals, one column each, in order.
	Principals []LabeledPrincipal
	// Resource is the resource's name.
	Resource string
	// Views are the views to report, in the order to list them.
	Views []string
	// Rows are the rows to report on.
	Rows []map[string]any
}

// AccessReport writes who can see what: a Markdown table with a line per row of Rows (in order, headed by the row's
// key) and a column per principal, each cell the views the principal's gate grants, or "-". It is deterministic, so a
// committed copy shows every change of access in review. A "|" in a cell is escaped, so it can't split the cell.
func AccessReport(ctx context.Context, options AccessReportOptions) (string, error) {
	if err := checkPrincipals(options.GateOptions, options.Principals); err != nil {
		return "", err
	}

	key, err := keyColumns(options.Policy, "AccessReport", options.Resource)
	if err != nil {
		return "", err
	}

	labels := make([]string, len(options.Principals))
	columns := make([][]decided, len(options.Principals))

	for index, labeled := range options.Principals {
		labels[index] = labeled.Label

		rows, err := decideFor(ctx, options.Policy, options.GateOptions, labeled.Principal, options.Resource, key,
			options.Rows, options.Views)
		if err != nil {
			return "", err
		}

		columns[index] = rows
	}

	lines := []string{line("key", labels), line("---", slices.Repeat([]string{"---"}, len(labels)))}

	for row := range options.Rows {
		cells := make([]string, len(columns))

		for column, rows := range columns {
			granted := []string{}

			for view, isAllowed := range rows[row].allowed {
				if isAllowed {
					granted = append(granted, options.Views[view])
				}
			}

			cells[column] = "-"
			if len(granted) > 0 {
				cells[column] = strings.Join(granted, ", ")
			}
		}

		lines = append(lines, line(columns[0][row].id, cells))
	}

	return strings.Join(lines, "\n"), nil
}

// checkPrincipals refuses a report without principals (which would have no key to head its lines with), with two of
// one label, or with gate options that name a principal of their own.
func checkPrincipals(options lamassu.GateOptions, principals []LabeledPrincipal) error {
	if options.Principal != nil {
		return usage("GateOptions.Principal must be nil: the report creates a gate for each of Principals")
	}

	if len(principals) == 0 {
		return usage("AccessReport needs at least one principal")
	}

	labels := []string{}

	for _, labeled := range principals {
		if slices.Contains(labels, labeled.Label) {
			return usage("two principals are labeled %q", labeled.Label)
		}

		labels = append(labels, labeled.Label)
	}

	return nil
}

// line is a line of a Markdown table.
func line(first string, cells []string) string {
	escaped := make([]string, 0, len(cells)+1)
	for _, cell := range slices.Concat([]string{first}, cells) {
		escaped = append(escaped, strings.ReplaceAll(cell, "|", `\|`))
	}

	return "| " + strings.Join(escaped, " | ") + " |"
}

// decideFor creates a gate for a principal and decides the rows for the views with it.
func decideFor(ctx context.Context, policy *lamassu.Policy, options lamassu.GateOptions, principal lamassu.Principal,
	resource string, key []string, rows []map[string]any, views []string,
) ([]decided, error) {
	options.Principal = principal

	gate, err := lamassu.NewGate(ctx, policy, options)
	if err != nil {
		return nil, fmt.Errorf("lamassutest: creating a gate: %w", err)
	}

	return decide(ctx, gate, resource, key, rows, views)
}

// BoundaryCheck is what [CheckBoundaryCoversAllow] checks.
type BoundaryCheck struct {
	// Policy is the policy whose boundary and allow rules are compared.
	Policy *lamassu.Policy
	// GateOptions are everything a gate needs but the principal, which must be left nil.
	GateOptions lamassu.GateOptions
	// Subject is the subject the service acts about, whose own rights are the baseline.
	Subject any
	// Resource is the resource's name.
	Resource string
	// View is the view whose rules are compared.
	View string
	// Rows are the rows to check on.
	Rows []map[string]any
}

// boundaryService is the name of the service [CheckBoundaryCoversAllow] plays.
const boundaryService = "lamassu-check"

// CheckBoundaryCoversAllow checks that a view's boundary rules cover its allow rules for a subject: a service acting about the
// subject sees every row the subject sees. Each row the subject's own gate allows and the service's doesn't is a
// failure, once per key, in row order. The service's scope is every view of the policy, so a rule reading another
// view through a delegation isn't cut off by it.
func CheckBoundaryCoversAllow(ctx context.Context, check BoundaryCheck) error {
	if check.GateOptions.Principal != nil {
		return usage("GateOptions.Principal must be nil: the check creates the subject's gate and the service's")
	}

	key, err := keyColumns(check.Policy, "CheckBoundaryCoversAllow", check.Resource)
	if err != nil {
		return err
	}

	views := []string{check.View}

	own, err := decideFor(ctx, check.Policy, check.GateOptions, lamassu.User{ID: check.Subject}, check.Resource, key,
		check.Rows, views)
	if err != nil {
		return err
	}

	service := lamassu.Service{Name: boundaryService, About: check.Subject, Scope: viewIDs(check.Policy)}

	boundary, err := decideFor(ctx, check.Policy, check.GateOptions, service, check.Resource, key, check.Rows, views)
	if err != nil {
		return err
	}

	boundaryIDs := allowedIDs(boundary)
	failures := []string{}

	for _, id := range allowedIDs(own) {
		if !slices.Contains(boundaryIDs, id) {
			failures = append(failures, id+" is allowed, and not boundary")
		}
	}

	return report(fmt.Sprintf("The boundary rules of %s.%s don't cover its allow rules for %s", check.Resource,
		check.View, textOf(check.Subject)), failures)
}

// viewIDs names every view of a policy as a principal's scope does, `resource.view`, in name order.
func viewIDs(policy *lamassu.Policy) []string {
	ids := []string{}

	for resource, description := range policy.Describe().Resources {
		for view := range description.Views {
			ids = append(ids, resource+"."+view)
		}
	}

	slices.Sort(ids)

	return ids
}
