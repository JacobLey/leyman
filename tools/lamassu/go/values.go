package lamassu

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// valueSet is a set value as rules read it: its elements, strings or int64s, without duplicates (SPEC.md section 4).
type valueSet map[any]struct{}

// newValueSet is the set of some elements. A set is never changed once made, so the empty set is a nil map, which reads
// as an empty one and takes no memory.
func newValueSet(elements []any) valueSet {
	if len(elements) == 0 {
		return nil
	}

	set := make(valueSet, len(elements))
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

	for index := range elements {
		element, ok := scalarOf(typ.scalar, list.Index(index).Interface())
		if !ok {
			return checked{value: nil, raw: nil}, fmt.Sprintf("must be an array of %ss, got %s", typ.scalar,
				describeValue(value))
		}

		elements[index] = element
	}

	// A copy of the caller's set, of the caller's type: a []string stays a []string
	raw := reflect.New(list.Type()).Elem()
	if list.Kind() == reflect.Slice {
		raw = reflect.MakeSlice(list.Type(), list.Len(), list.Len())
	}

	reflect.Copy(raw, list)

	return checked{value: newValueSet(elements), raw: raw.Interface()}, ""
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

// scalarOf is a scalar as rules read it: a string, an int64 for an integer or timestamp, or a boolean. A plain string or
// int64 is returned as the value it came in, which boxing it again would copy.
func scalarOf(scalar string, value any) (any, bool) {
	switch scalar {
	case scalarString:
		if text, ok := value.(string); ok {
			return value, utf8.ValidString(text)
		}

		return stringOf(value)
	case scalarBoolean:
		flag, ok := value.(bool)

		return flag, ok
	case scalarTimestamp:
		// UnixMilli floors, on either side of the epoch, as SPEC.md section 4 reads a database time ("Database times")
		if at, ok := value.(time.Time); ok {
			return safeInt64(at.UnixMilli())
		}
	}

	if number, ok := value.(int64); ok {
		_, safe := safeInt64(number)

		return value, safe
	}

	return safeInteger(value)
}

// stringOf is a well-formed string, or a value of a named string type (type ID string) as a plain string. A string
// that isn't valid UTF-8 is no string (SPEC.md section 4): another implementation could read it as a different one.
func stringOf(value any) (string, bool) {
	text, ok := value.(string)
	if !ok {
		named := reflect.ValueOf(value)
		if named.Kind() != reflect.String {
			return "", false
		}

		text = named.String()
	}

	return text, utf8.ValidString(text)
}

func describeValue(value any) string {
	text, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprintf("%T", value)
	}

	return string(text)
}

// idOf identifies values as rules read them, for the memo and the transition table: a key's columns, or a fact's key.
// It is injective, so two keys share an id only when their values are equal: each value is written with a tag for its
// type, and a string with its length before its bytes as they are. (JSON wouldn't do: it writes every byte that isn't
// valid UTF-8 as U+FFFD, so keys differing only in such bytes would share an id.)
func idOf(values []any) string {
	var built strings.Builder

	for _, value := range values {
		switch typed := value.(type) {
		case string:
			built.WriteString("s" + strconv.Itoa(len(typed)) + ":" + typed)
		case int64:
			built.WriteString("i" + strconv.FormatInt(typed, 10) + ";")
		case bool:
			built.WriteString("b" + strconv.FormatBool(typed) + ";")
		default:
			// null, the only other value a key column, fact key or transition holds
			built.WriteString("n;")
		}
	}

	return built.String()
}
