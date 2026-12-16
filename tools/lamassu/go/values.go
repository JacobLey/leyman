package lamassu

import (
	"encoding/json"
	"fmt"
	"reflect"
	"time"
)

// valueSet is a set value as rules read it: its elements, strings or int64s, without duplicates (SPEC.md section 4).
type valueSet map[any]struct{}

func newValueSet(elements []any) valueSet {
	set := valueSet{}
	for _, element := range elements {
		set[element] = struct{}{}
	}

	return set
}

// checked is a value read against its declared type: the value rules read (strings, int64s, booleans, a valueSet, a
// record's fields as rules read them, or nil), and a copy of the value as given, which code rules get and calls
// return.
type checked struct {
	value any
	raw   any
}

// checkValue reads a value against its declared type (SPEC.md section 4), never coercing it: present is false for a
// column or field the object doesn't have. Besides the values of the JSON data model, an integer or timestamp may be
// any Go integer or a whole float within the safe range, a timestamp a [time.Time], and a set any slice. The message
// says what is wrong, for the caller's error.
func checkValue(typ *valueType, value any, present bool) (checked, string) {
	if !present {
		return checked{value: nil, raw: nil}, "is missing"
	}

	if value == nil {
		if typ.nullable {
			return checked{value: nil, raw: nil}, ""
		}

		return checked{value: nil, raw: nil}, "is null, but " + typ.name() + " isn't nullable"
	}

	if typ.kind == setType {
		return checkSet(typ, value)
	}

	if typ.kind == recordType {
		return checkRecord(typ, value)
	}

	scalar, ok := scalarOf(typ.scalar, value)
	if !ok {
		return checked{value: nil, raw: nil}, fmt.Sprintf("must be %s, got %s", typ.name(), describeValue(value))
	}

	return checked{value: scalar, raw: value}, ""
}

func checkSet(typ *valueType, value any) (checked, string) {
	list := reflect.ValueOf(value)
	if list.Kind() != reflect.Slice && list.Kind() != reflect.Array {
		return checked{value: nil, raw: nil}, fmt.Sprintf("must be an array of %ss, got %s", typ.scalar,
			describeValue(value))
	}

	elements := make([]any, list.Len())
	raw := make([]any, list.Len())

	for index := range elements {
		raw[index] = list.Index(index).Interface()

		element, ok := scalarOf(typ.scalar, raw[index])
		if !ok {
			return checked{value: nil, raw: nil}, fmt.Sprintf("must be an array of %ss, got %s", typ.scalar,
				describeValue(value))
		}

		elements[index] = element
	}

	return checked{value: newValueSet(elements), raw: raw}, ""
}

func checkRecord(typ *valueType, value any) (checked, string) {
	record, ok := value.(map[string]any)
	if !ok {
		return checked{value: nil, raw: nil}, "must be an object, got " + describeValue(value)
	}

	values := map[string]any{}
	raw := map[string]any{}

	for _, field := range sortedKeys(typ.fields) {
		fieldValue, present := record[field]

		read, message := checkValue(typ.fields[field], fieldValue, present)
		if message != "" {
			return checked{value: nil, raw: nil}, "field " + field + " " + message
		}

		values[field] = read.value
		raw[field] = read.raw
	}

	return checked{value: values, raw: raw}, ""
}

// scalarOf is a scalar as rules read it: a string, an int64 for an integer or timestamp, or a boolean.
func scalarOf(scalar string, value any) (any, bool) {
	switch scalar {
	case scalarString:
		text, ok := value.(string)

		return text, ok
	case scalarBoolean:
		flag, ok := value.(bool)

		return flag, ok
	case scalarTimestamp:
		if at, ok := value.(time.Time); ok {
			return safeInt64(at.UnixMilli())
		}
	}

	return safeInteger(value)
}

func describeValue(value any) string {
	text, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprintf("%T", value)
	}

	return string(text)
}

// idOf identifies values as rules read them, for the memo: a key's columns, or a fact's key.
func idOf(values []any) string {
	return jsonText(values)
}
