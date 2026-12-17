package lamassu

import (
	"encoding/json"
	"fmt"
	"slices"
)

// Principal is who a gate decides for (SPEC.md section 7.1): a [User], a [Delegated] user, a [Service] acting about a
// subject, or an [UnboundedService]. A subject has the policy's subject type: a string, or a safe integer (any Go
// integer, or a whole float).
type Principal interface {
	// principal seals the interface: these four kinds are the only principals.
	principal() principalFields
}

// User is a user acting for themselves, playing the views' allow rules. ID is the subject.
type User struct {
	ID any
}

// Delegated is an agent acting for a user, playing the user's allow rules within Scope. User is the subject.
type Delegated struct {
	User  any
	Agent string
	// Scope lists the view ids (`resource.view`) and write op ids the agent may use: a view outside it is denied, and
	// unknown at a delegation hop. Nil is not given, which is a usage error; an empty scope allows nothing.
	Scope []string
}

// Service is a service acting about a subject, playing the views' boundary rules within Scope. About is the subject.
type Service struct {
	Name  string
	About any
	// Scope is as [Delegated]'s.
	Scope []string
}

// UnboundedService is a service acting about no subject, allowed every view in Scope that no deny rule denies, for
// the reason it gives. Creating a gate for one writes an audit entry.
type UnboundedService struct {
	Name   string
	Reason string
	// Scope is as [Delegated]'s.
	Scope []string
}

const (
	kindUser             = "user"
	kindDelegated        = "delegated"
	kindService          = "service"
	kindUnboundedService = "unbounded-service"
)

// MarshalJSON writes the principal as SPEC.md section 7.1 does, with its kind.
func (p User) MarshalJSON() ([]byte, error) {
	return marshalPrincipal(map[string]any{keyKind: kindUser, "id": p.ID})
}

// MarshalJSON writes the principal as SPEC.md section 7.1 does, with its kind.
func (p Delegated) MarshalJSON() ([]byte, error) {
	return marshalPrincipal(map[string]any{
		keyKind: kindDelegated, kindUser: p.User, "agent": p.Agent, keyScope: p.Scope,
	})
}

// MarshalJSON writes the principal as SPEC.md section 7.1 does, with its kind.
func (p Service) MarshalJSON() ([]byte, error) {
	return marshalPrincipal(map[string]any{
		keyKind: kindService, keyName: p.Name, "about": p.About, keyScope: p.Scope,
	})
}

// MarshalJSON writes the principal as SPEC.md section 7.1 does, with its kind.
func (p UnboundedService) MarshalJSON() ([]byte, error) {
	return marshalPrincipal(map[string]any{
		keyKind: kindUnboundedService, keyName: p.Name, keyReason: p.Reason, keyScope: p.Scope,
	})
}

func marshalPrincipal(fields map[string]any) ([]byte, error) {
	data, err := json.Marshal(fields)
	if err != nil {
		return nil, fmt.Errorf("lamassu: writing a principal: %w", err)
	}

	return data, nil
}

// principalFields are a principal's fields, whatever its kind; subjectField names the field holding the subject.
type principalFields struct {
	kind         string
	subject      any
	subjectField string
	names        map[string]string
	scope        []string
	scoped       bool
}

func (p User) principal() principalFields {
	return principalFields{
		kind: kindUser, subject: p.ID, subjectField: "id", names: nil, scope: nil, scoped: false,
	}
}

func (p Delegated) principal() principalFields {
	return principalFields{
		kind: kindDelegated, subject: p.User, subjectField: kindUser, names: map[string]string{"agent": p.Agent},
		scope: p.Scope, scoped: true,
	}
}

func (p Service) principal() principalFields {
	return principalFields{
		kind: kindService, subject: p.About, subjectField: "about", names: map[string]string{keyName: p.Name},
		scope: p.Scope, scoped: true,
	}
}

func (p UnboundedService) principal() principalFields {
	return principalFields{
		kind: kindUnboundedService, subject: nil, subjectField: "", names: map[string]string{
			keyName: p.Name, keyReason: p.Reason,
		},
		scope: p.Scope, scoped: true,
	}
}

// checkedPrincipal is a valid principal: its subject as rules read it (nil for an unbounded service), its scope (nil
// for a user, who has none), and the rules it plays.
type checkedPrincipal struct {
	subject any
	scope   map[string]bool
	play    play
}

// isPrincipalValue is one of the four kinds of principal. A pointer to one, typed nil or not, isn't a principal: the
// gate tells the kinds apart by their values.
func isPrincipalValue(principal Principal) bool {
	switch principal.(type) {
	case User, Delegated, Service, UnboundedService:
		return true
	default:
		return false
	}
}

// checkPrincipal checks a principal (SPEC.md section 7.1): its subject has the policy's subject type, its names
// aren't blank, and its scope names only views and write ops of the policy.
func (p *Policy) checkPrincipal(principal Principal) (checkedPrincipal, error) {
	out := checkedPrincipal{subject: nil, scope: nil, play: playAllow}
	if !isPrincipalValue(principal) {
		return out, usageError("principal is required: a User, Delegated, Service or UnboundedService, not %T",
			principal)
	}

	fields := principal.principal()

	for _, field := range sortedKeys(fields.names) {
		if isBlank(fields.names[field]) {
			return out, usageError("principal.%s must be a non-blank string", field)
		}
	}

	if fields.subjectField != "" {
		subject, ok := p.subjectOf(fields.subject)
		if !ok {
			return out, usageError("principal.%s must be %s", fields.subjectField, p.subjectName())
		}

		out.subject = subject
	}

	if fields.scoped {
		scope, err := p.scopeOf(fields.scope)
		if err != nil {
			return out, err
		}

		out.scope = scope
	}

	if fields.kind == kindService {
		out.play = playBoundary
	}

	if fields.kind == kindUnboundedService {
		out.play = playUnbounded
	}

	return out, nil
}

func (p *Policy) subjectOf(value any) (any, bool) {
	if p.doc.subject == scalarString {
		return stringOf(value)
	}

	return safeInteger(value)
}

func (p *Policy) subjectName() string {
	if p.doc.subject == scalarString {
		return "a string"
	}

	return "a safe integer"
}

func (p *Policy) scopeOf(ids []string) (map[string]bool, error) {
	if ids == nil {
		return nil, usageError("principal.scope must list view ids: nil isn't given (an empty scope allows nothing)")
	}

	known := p.scopeIDs()
	scope := map[string]bool{}

	for _, id := range ids {
		if !known[id] {
			return nil, usageError("principal.scope names %q, which isn't a view or write op of the policy", id)
		}

		scope[id] = true
	}

	return scope, nil
}

// CloseScope closes a scope over delegation (SPEC.md section 7.1, "closing" a scope): the ids listed, then every view
// their deny, allow and boundary rules reach through `visible`, directly or through others, each once, in the order
// first reached. A write op reaches the views [Policy.Describe] lists for it (its target, its after view and the views
// its rules delegate to). A delegated or service principal sees a view only if every view it delegates to is in its
// scope too, so pass the closed list as its Scope to let the listed views work in full. A scope is never closed
// implicitly, so it always says exactly which views a principal reaches. An id that isn't a view or write op of the
// policy is an [ErrUsage] error. The result is a new slice, never nil.
func CloseScope(policy *Policy, ids []string) ([]string, error) {
	if policy == nil {
		return nil, usageError("policy is required")
	}

	known := policy.scopeIDs()
	closed := []string{}

	for _, listed := range ids {
		if !known[listed] {
			return nil, usageError("%q isn't a view or write op of the policy", listed)
		}

		if !slices.Contains(closed, listed) {
			closed = append(closed, listed)
		}
	}

	// The queue holds what is reached and not yet walked, so each view reached is walked in turn.
	targets := policy.delegationTargets()
	queue := slices.Clone(closed)

	for len(queue) > 0 {
		for _, to := range targets[queue[0]] {
			if !slices.Contains(closed, to) {
				closed = append(closed, to)
				queue = append(queue, to)
			}
		}

		queue = queue[1:]
	}

	return closed, nil
}

// delegationTargets lists what each view reaches through `visible` and each write op reads, in order.
func (p *Policy) delegationTargets() map[string][]string {
	targets := map[string][]string{}

	for _, edge := range p.delegations {
		targets[edge.From] = append(targets[edge.From], edge.To)
	}

	for _, resource := range p.resources {
		if resource.writes != nil {
			for _, op := range resource.writes.ops {
				targets[op.id] = op.views
			}
		}
	}

	return targets
}

// scopeIDs are the ids a scope may name: every view and write op of the policy.
func (p *Policy) scopeIDs() map[string]bool {
	ids := map[string]bool{}

	for _, resource := range p.resources {
		for _, view := range resource.views {
			ids[view.id] = true
		}

		if resource.writes != nil {
			for _, op := range resource.writes.ops {
				ids[op.id] = true
			}
		}
	}

	return ids
}
