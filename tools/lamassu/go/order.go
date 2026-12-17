package lamassu

import (
	"slices"
	"strconv"
)

// The order of a page (SPEC.md section 7.7, "Order").

// Direction is the direction a page orders a column in: [Asc] or [Desc].
type Direction string

// The directions of an order column. Ascending orders integers and timestamps by value, strings by code unit, and
// false before true.
const (
	Asc  Direction = "asc"
	Desc Direction = "desc"
)

// Nulls says where a nullable order column's nulls come, whatever its direction: [NullsFirst] or [NullsLast].
type Nulls string

// Where nulls come in an order.
const (
	NullsFirst Nulls = "first"
	NullsLast  Nulls = "last"
)

// PageOrder is one column a page is ordered by: a key column or a column of one of the page's required views, since
// ordering by a column the caller can't read would show its values through the order of the rows it can. The column
// is scalar, not a set, and named once in an order. Nulls is given exactly for a nullable column: Postgres puts nulls
// last ascending and first descending, so the choice is always the caller's.
//
// After the order's columns, a page is in key order, ascending, so no two rows tie: a descending key is
// []PageOrder{{Column: "id", Direction: Desc}}.
type PageOrder struct {
	Column    string    `json:"column"`
	Direction Direction `json:"direction"`
	// Nulls is "" for a column that is never null.
	Nulls Nulls `json:"nulls,omitempty"`
}

// checkOrder checks a page's order against the columns it may order by (SPEC.md section 7.7), returning a copy, empty
// for none.
func checkOrder(resource *compiledResource, required []*compiledView, order []PageOrder) ([]PageOrder, error) {
	out := make([]PageOrder, len(order))
	orderable := slices.Clone(resource.key)

	for _, view := range required {
		orderable = append(orderable, view.columns...)
	}

	for index, entry := range order {
		entryAt := "order[" + strconv.Itoa(index) + "]"

		typ := resource.columns[entry.Column]
		if !slices.Contains(orderable, entry.Column) {
			return nil, usageError("%s.Column %q must be a key column or a column of a required view of %s", entryAt,
				entry.Column, resource.name)
		}

		if typ.kind != scalarType {
			return nil, usageError("%s.Column %s is a set, which has no order", entryAt, entry.Column)
		}

		if slices.ContainsFunc(order[:index], func(before PageOrder) bool { return before.Column == entry.Column }) {
			return nil, usageError("%s.Column %s is ordered by twice", entryAt, entry.Column)
		}

		if entry.Direction != Asc && entry.Direction != Desc {
			return nil, usageError("%s.Direction must be %q or %q", entryAt, Asc, Desc)
		}

		if err := checkNulls(entryAt, entry, typ.nullable); err != nil {
			return nil, err
		}

		out[index] = entry
	}

	return out, nil
}

func checkNulls(entryAt string, entry PageOrder, nullable bool) error {
	if !nullable && entry.Nulls != "" {
		return usageError("%s may not have Nulls: %s is never null", entryAt, entry.Column)
	}

	if nullable && entry.Nulls != NullsFirst && entry.Nulls != NullsLast {
		return usageError("%s.Nulls must be %q or %q: %s may be null", entryAt, NullsFirst, NullsLast, entry.Column)
	}

	return nil
}

// positionColumns are a position's columns: the key's, in key order, then the order's that aren't key columns, in
// order.
func positionColumns(resource *compiledResource, order []PageOrder) []string {
	columns := slices.Clone(resource.key)

	for _, entry := range order {
		if !slices.Contains(columns, entry.Column) {
			columns = append(columns, entry.Column)
		}
	}

	return columns
}
