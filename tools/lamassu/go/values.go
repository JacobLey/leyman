package lamassu

// valueSet is a set value as rules read it: its elements, strings or int64s, without duplicates (SPEC.md section 4).
type valueSet map[any]struct{}

func newValueSet(elements []any) valueSet {
	set := valueSet{}
	for _, element := range elements {
		set[element] = struct{}{}
	}

	return set
}
