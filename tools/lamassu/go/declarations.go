package lamassu

import "slices"

// These accessors read back what a policy declares, for tools such as lamassutest that need more than [Policy.Describe]
// (whose shape SPEC.md fixes) says. Each returns a copy, as the rule builder's types write it, so nothing a caller
// changes reaches the policy.

// KeyColumns are a resource's key columns, in the order the policy declares them. It is false for a resource the
// policy doesn't have.
func (p *Policy) KeyColumns(resource string) ([]string, bool) {
	declared, ok := p.doc.resources[resource]
	if !ok {
		return nil, false
	}

	return slices.Clone(declared.key), true
}

// ViewerFact is a viewer fact's declaration: its name and type. It is false for a fact the policy doesn't declare.
func (p *Policy) ViewerFact(name string) (FactInput, bool) {
	for _, fact := range p.doc.facts {
		if fact.name == name {
			return factInputOf(fact), true
		}
	}

	return FactInput{Name: "", Type: nil}, false
}

// RowFact is a resource's row fact declaration: its name, key columns, type and relation ("" for none). It is false
// for a resource the policy doesn't have, or a fact the resource doesn't declare.
func (p *Policy) RowFact(resource, name string) (RowFactInput, bool) {
	declared, ok := p.doc.resources[resource]
	if !ok {
		return RowFactInput{Name: "", Key: nil, Type: nil, Relation: ""}, false
	}

	for _, fact := range declared.facts {
		if fact.name == name {
			return RowFactInput{
				Name: fact.name, Key: slices.Clone(fact.key), Type: factInputOf(fact).Type, Relation: fact.relation,
			}, true
		}
	}

	return RowFactInput{Name: "", Key: nil, Type: nil, Relation: ""}, false
}

// factInputOf writes a fact's declaration as the builder does: a record's type as a RecordType of its fields, any
// other as its ValueType.
func factInputOf(fact factDoc) FactInput {
	if fact.typ.kind != recordType {
		return FactInput{Name: fact.name, Type: ValueType(fact.typ.name())}
	}

	fields := make(map[string]ValueType, len(fact.typ.fields))
	for name, field := range fact.typ.fields {
		fields[name] = ValueType(field.name())
	}

	return FactInput{Name: fact.name, Type: RecordType{Fields: fields, Nullable: fact.typ.nullable}}
}
