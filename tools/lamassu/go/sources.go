package lamassu

import (
	"context"
	"encoding/json"
	"fmt"
)

// LoaderContext is what every loader receives besides its keys (SPEC.md section 7.2): the principal's subject as
// rules read it (a string or an int64, nil for an unbounded service) and the gate's now.
type LoaderContext struct {
	Subject any
	Now     int64
}

// FactLoader loads a viewer fact: its value, of the fact's declared type, or nil for null. An error fails the call
// that needed the fact, unchanged, and every later call that needs it.
type FactLoader func(ctx context.Context, loader LoaderContext) (any, error)

// RowFactLoader loads a row fact by key (SPEC.md section 7.2). It receives distinct keys, each an object of the fact's
// key columns with the values as rules read them (strings, int64s or booleans), and returns one [Answer] per key, in
// any order, each naming the key it is for: a query's rows come back in an order of their own, and a value says nothing
// of whose it is. A key it doesn't answer or answers twice, an answer for a key it wasn't asked for and a value of the
// wrong type are each a [KindLoader] error, and an error it returns fails the call unchanged. Either way the gate fails
// closed, for every key it asked.
type RowFactLoader func(ctx context.Context, loader LoaderContext, keys []map[string]any) ([]Answer, error)

// Answer is a row fact's value for one key.
type Answer struct {
	// Key holds the fact's key columns, as a row holds them; other columns aren't read. The key the loader was given
	// will do.
	Key map[string]any
	// Value is of the fact's declared type, or nil for null.
	Value any
}

// RowLoader loads rows by key (SPEC.md section 7.2). It receives distinct keys, each an object of the resource's key
// columns with the values as rules read them, and returns one row per key, in the same order, nil where there is none.
// Fewer or more rows than keys, or a row whose key isn't the one asked for in its place, is a [KindLoader] error, and
// an error it returns fails the call unchanged. Either way the gate fails closed, for every key it asked.
type RowLoader func(ctx context.Context, loader LoaderContext, keys []map[string]any) ([]map[string]any, error)

// Sources are what a gate loads facts and rows through (SPEC.md section 7). A nil loader is not given.
//
// A load is shared: calls that need a fact or row another call is loading await that load. So a loader's context has
// the values of the context of the call that started it, but not its cancellation or deadline: a call that gives up
// leaves the load to the calls still awaiting it. When the last of them gives up, the loader's context is canceled, and
// that call returns only once the loader has, so nothing it used (a pgx.Tx, say) is still in use. A loader that doesn't
// return when its context is done holds its call for as long. Its keys are copies, so changing one changes nothing the
// gate holds.
type Sources struct {
	// Facts are the viewer facts' loaders, by name.
	Facts map[string]FactLoader
	// Resources are each resource's loaders, by resource name.
	Resources map[string]ResourceSources
}

// ResourceSources are one resource's loaders.
type ResourceSources struct {
	// Load loads rows by key, for reads by key and delegations to the resource's views.
	Load RowLoader
	// Facts are the row facts' loaders, by name.
	Facts map[string]RowFactLoader
}

func (s *Sources) viewerFact(name string) FactLoader {
	return s.Facts[name]
}

func (s *Sources) rowFact(resource, name string) RowFactLoader {
	return s.Resources[resource].Facts[name]
}

func (s *Sources) load(resource string) RowLoader {
	return s.Resources[resource].Load
}

// checkSources checks the sources name only viewer facts, resources and row facts the policy declares: a name it
// doesn't know is most likely a typo, which would leave the fact it was meant for without a source.
func (p *Policy) checkSources(sources *Sources) error {
	for _, name := range sortedKeys(sources.Facts) {
		if _, ok := p.viewerFacts[name]; !ok && sources.Facts[name] != nil {
			return usageError("sources.Facts names %q, which isn't a viewer fact of the policy", name)
		}
	}

	for _, name := range sortedKeys(sources.Resources) {
		resource, ok := p.resources[name]
		if !ok {
			return usageError("sources.Resources names %q, which isn't a resource of the policy", name)
		}

		facts := sources.Resources[name].Facts
		for _, fact := range sortedKeys(facts) {
			if _, ok := resource.rowFacts[fact]; !ok && facts[fact] != nil {
				return usageError("sources.Resources[%q].Facts names %q, which isn't a row fact of %s", name, fact,
					name)
			}
		}
	}

	return nil
}

// missingSources lists the sources deny rules read that the gate wasn't given, in policy order.
func (p *Policy) missingSources(sources *Sources) []string {
	missing := []string{}

	for _, fact := range p.required.viewerFacts {
		if sources.viewerFact(fact) == nil {
			missing = append(missing, "Facts["+jsonText(fact)+"]")
		}
	}

	for _, resource := range sortedKeys(p.required.rowFacts) {
		for _, fact := range p.required.rowFacts[resource] {
			if sources.rowFact(resource, fact) == nil {
				missing = append(missing, "Resources["+jsonText(resource)+"].Facts["+jsonText(fact)+"]")
			}
		}
	}

	for _, resource := range p.required.loaders {
		if sources.load(resource) == nil {
			missing = append(missing, "Resources["+jsonText(resource)+"].Load")
		}
	}

	return missing
}

// isProvided reports whether the gate can load a tier: a viewer or row fact needs its loader, and a delegation the
// target resource's Load, unless it's a self-delegation. It asks the sources as given, on every read, and the gate
// keeps no record of the answers. Deliberately so: this is about 1% of the benchmarks' time (go test -bench .
// -cpuprofile), and a gate serves one request, so there would be nothing to keep fresh in exchange.
func (s *Sources) isProvided(resource string, entry *tierEntry) bool {
	if entry.kind == TierViewer {
		return s.viewerFact(entry.name) != nil
	}

	if entry.kind == TierRow {
		return s.rowFact(resource, entry.name) != nil
	}

	return entry.self || s.load(entry.resource) != nil
}

// AuditKind is the kind of an [AuditEntry] (SPEC.md section 7.6).
type AuditKind string

// The kinds of [AuditEntry].
const (
	// AuditUnboundedService is written when a gate is created for an [UnboundedService].
	AuditUnboundedService AuditKind = kindUnboundedService
	// AuditBypass is written on each [Gate.UnsafeBypass], before it returns the rows.
	AuditBypass AuditKind = "bypass"
	// AuditCodeRule is written once per call and code rule it ran, after the call's evaluation, however it ended.
	AuditCodeRule AuditKind = "code-rule"
)

// AuditEntry is what the audit sink receives (SPEC.md section 7.6). Each kind has only some of the fields, as its
// JSON form shows.
type AuditEntry struct {
	Kind      AuditKind
	Principal Principal
	// Resource is a bypass's, or that of the rows a code rule ran for.
	Resource string
	// Rule is a code rule's name.
	Rule string
	// Keys are a bypass's rows', or those of the rows a code rule ran for, each once, in first-run order.
	Keys []map[string]any
	// Reason is an unbounded service's or a bypass's.
	Reason string
	Now    int64
}

// AuditSink receives audit entries. One call's entries arrive one at a time, each awaited before the next, in SPEC.md
// section 7.6's order. Calls running at the same time, on one gate or on several, may call the sink at the same time,
// so it must be safe for concurrent use, as an [net/http.Handler] must: an app shares one sink across its requests
// and gates. An error fails the call that wrote the entry, unchanged (or, for an unbounded service, creating the
// gate).
//
// The entries of the code rules a call ran are written after its evaluation, however that ended. Their context has the
// values of the call's, but isn't canceled with it, so a run is audited though its caller has gone: bound the sink's
// work yourself.
type AuditSink func(ctx context.Context, entry AuditEntry) error

// MarshalJSON writes the entry as SPEC.md section 7.6 does: only its kind's fields.
func (e AuditEntry) MarshalJSON() ([]byte, error) {
	out := map[string]any{keyKind: e.Kind, "principal": e.Principal, "now": e.Now}

	switch e.Kind {
	case AuditUnboundedService:
		out[keyReason] = e.Reason
	case AuditBypass:
		out["resource"] = e.Resource
		out["keys"] = e.Keys
		out[keyReason] = e.Reason
	case AuditUncheckedAggregate, AuditRawWrite:
		out["resource"] = e.Resource
		out[keyReason] = e.Reason
	case AuditCodeRule:
		out["resource"] = e.Resource
		out["rule"] = e.Rule
		out["keys"] = e.Keys
	}

	data, err := json.Marshal(out)
	if err != nil {
		return nil, fmt.Errorf("lamassu: writing an audit entry: %w", err)
	}

	return data, nil
}
