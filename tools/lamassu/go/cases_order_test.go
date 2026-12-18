package lamassu_test

import (
	"bytes"
	"cmp"
	"encoding/json"
	"slices"
	"unicode/utf16"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// Ordered pages in the case vectors (SPEC.md sections 7.7 and 11).

// errRefusedByType stands for the usage error a vector expects of a request Go's types can't hold, which no Go caller
// can write: an order that isn't a list, an entry with a field PageOrder doesn't have, or a count's order or optional
// views, since CountOptions has neither (SPEC.md sections 7.3 and 7.7).
var errRefusedByType = &lamassu.Error{ //nolint:exhaustruct_v5 // A usage error, as the gate's are
	Kind: lamassu.KindUsage, Message: "Go's types rule out this request",
}

// orderOf is a page's order in Go, nil for none, or false when Go's types can't hold the vector's request: its order,
// or a count's optional views.
func orderOf(call string, raw json.RawMessage, optional []string) ([]lamassu.PageOrder, bool) {
	if call == "countVisible" && optional != nil {
		return nil, false
	}

	if raw == nil {
		return nil, true
	}

	var order []lamassu.PageOrder

	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()

	if call == "countVisible" || decoder.Decode(&order) != nil {
		return nil, false
	}

	return order, true
}

// sortedRows are rows sorted by an order, then by key ascending.
func sortedRows(rows []map[string]any, order []lamassu.PageOrder, key []string) []map[string]any {
	return slices.SortedStableFunc(slices.Values(rows), func(left, right map[string]any) int {
		return compareRows(left, right, order, key)
	})
}

// afterPosition is the index of the first row after a position.
func afterPosition(rows []map[string]any, after map[string]any, order []lamassu.PageOrder, key []string) int {
	for index, row := range rows {
		if compareRows(row, after, order, key) > 0 {
			return index
		}
	}

	return len(rows)
}

func compareRows(left, right map[string]any, order []lamassu.PageOrder, key []string) int {
	for _, entry := range order {
		if compared := compareOrdered(left[entry.Column], right[entry.Column], entry); compared != 0 {
			return compared
		}
	}

	for _, column := range key {
		if compared := compareScalars(left[column], right[column]); compared != 0 {
			return compared
		}
	}

	return 0
}

// compareOrdered compares two values of an order column: nulls where Nulls says, whatever the direction.
func compareOrdered(left, right any, entry lamassu.PageOrder) int {
	nullsFirst := 1
	if entry.Nulls == lamassu.NullsLast {
		nullsFirst = -1
	}

	switch {
	case left == nil && right == nil:
		return 0
	case left == nil:
		return -nullsFirst
	case right == nil:
		return nullsFirst
	case entry.Direction == lamassu.Desc:
		return -compareScalars(left, right)
	default:
		return compareScalars(left, right)
	}
}

// compareScalars compares integers and timestamps by value, strings by code unit, and false before true. A vector's
// numbers decode as float64 and the gate's positions hold int64, both exact for safe integers.
func compareScalars(left, right any) int {
	switch typed := left.(type) {
	case string:
		other, _ := right.(string)

		return slices.Compare(utf16.Encode([]rune(typed)), utf16.Encode([]rune(other)))
	case bool:
		other, _ := right.(bool)

		return cmp.Compare(boolRank(typed), boolRank(other))
	default:
		return cmp.Compare(numberOf(left), numberOf(right))
	}
}

func boolRank(value bool) int {
	if value {
		return 1
	}

	return 0
}

func numberOf(value any) float64 {
	switch typed := value.(type) {
	case int64:
		return float64(typed)
	default:
		number, _ := value.(float64)

		return number
	}
}
