// Package jsonv decodes JSON into values that keep the order of object keys that JavaScript's JSON.parse does.
//
// genever generates fields and types in the order of Keys, as the TypeScript genever generates them in its objects'
// order, which a map would lose. It visits them, which decides which of several mistakes is reported, in the order of
// SortedKeys instead.
package jsonv

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

// A Value is a decoded JSON value: nil, bool, float64, string, []Value or *Object, or an int64 for an integer that a
// float64 would round, so that a number is the same Value however it is written.
type Value = any

// Integer is the value of an integer.
func Integer(value *big.Int) any {
	float, accuracy := new(big.Float).SetInt(value).Float64()
	if accuracy != big.Exact && value.IsInt64() {
		return value.Int64()
	}

	return float
}

// Float is a value as a float64, rounded, and whether it is a number.
func Float(value Value) (float64, bool) {
	if integer, ok := value.(int64); ok {
		return float64(integer), true
	}

	float, ok := value.(float64)

	return float, ok
}

// An Object is a JSON object, with its keys in the order a JavaScript object keeps them (ECMA-262's
// OrdinaryOwnPropertyKeys, https://tc39.es/ecma262/#sec-ordinaryownpropertykeys): array indices, such as "0" and "12"
// but not "012", first in ascending numeric order, then the other keys in the order they were first written.
type Object struct {
	values map[string]Value
	keys   []string
	// indices is how many of the first keys are array indices.
	indices int
}

// NewObject returns an empty object.
func NewObject() *Object {
	return &Object{values: map[string]Value{}, keys: nil, indices: 0}
}

// Set sets a key's value. A new key goes in its place in the object's order, and an existing one keeps its place, as in
// JavaScript.
func (o *Object) Set(key string, value Value) {
	if _, ok := o.values[key]; !ok {
		if index, isIndex := arrayIndex(key); isIndex {
			position, _ := slices.BinarySearchFunc(o.keys[:o.indices], index, func(other string, target uint64) int {
				otherIndex, _ := arrayIndex(other)

				return cmp.Compare(otherIndex, target)
			})
			o.keys = slices.Insert(o.keys, position, key)
			o.indices++
		} else {
			o.keys = append(o.keys, key)
		}
	}

	o.values[key] = value
}

// maxArrayIndex is the largest array index, 2^32 - 2 (https://tc39.es/ecma262/#array-index).
const maxArrayIndex = math.MaxUint32 - 1

// arrayIndex returns the number a key is the canonical decimal form of, if it is an array index.
func arrayIndex(key string) (uint64, bool) {
	if key == "" || (key[0] == '0' && key != "0") || strings.ContainsFunc(key, func(r rune) bool { return r < '0' || r > '9' }) {
		return 0, false
	}

	index, err := strconv.ParseUint(key, 10, 64)
	if err != nil || index > maxArrayIndex {
		return 0, false
	}

	return index, true
}

// Get returns a key's value, and whether the object has the key.
func (o *Object) Get(key string) (any, bool) {
	value, ok := o.values[key]

	return value, ok
}

// Keys returns the object's keys, in order: array indices first, as JavaScript's Object.keys returns them.
func (o *Object) Keys() []string {
	return o.keys
}

// SortedKeys returns the object's keys in UTF-16 code unit order, as RFC 8785 §3.2.3 sorts them
// (https://www.rfc-editor.org/rfc/rfc8785#section-3.2.3) and JavaScript compares strings: the order genever visits
// them in, so every implementation reports the same one of several mistakes.
func (o *Object) SortedKeys() []string {
	return slices.SortedFunc(slices.Values(o.keys), CompareCodeUnits)
}

// CompareCodeUnits compares strings by UTF-16 code unit, as JavaScript does.
func CompareCodeUnits(a, b string) int {
	return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
}

// Len returns the number of keys.
func (o *Object) Len() int {
	return len(o.keys)
}

// ErrSyntax is wrapped by every error Parse returns.
var ErrSyntax = errors.New("invalid JSON")

// Parse decodes one JSON document. A duplicate key keeps its first place and its last value, as JSON.parse does, and a
// number too large for a float64 is infinite. A byte order mark before it, as some editors write, is ignored, which RFC
// 8259 §8.1 allows (https://www.rfc-editor.org/rfc/rfc8259#section-8.1).
//
// A string with an escaped lone surrogate, such as "\ud800", fails: a Go string can't hold one, and encoding/json would
// read it as U+FFFD, so two keys that differ only there would silently become one. I-JSON forbids them too (RFC 7493
// §2.1, https://www.rfc-editor.org/rfc/rfc7493#section-2.1).
func Parse(data []byte) (any, error) {
	data = bytes.TrimPrefix(data, []byte("\ufeff"))
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()

	value, err := parseValue(decoder)
	if err != nil {
		return nil, err
	}

	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("%w: more than one value", ErrSyntax)
	}

	if offset := loneSurrogate(data); offset >= 0 {
		return nil, fmt.Errorf("%w: lone surrogate %s at offset %d, which a Go string can't hold", ErrSyntax,
			data[offset:offset+len(`\u0000`)], offset)
	}

	return value, nil
}

// loneSurrogate returns the offset of the first `\u` escape in valid JSON that is half of a UTF-16 surrogate pair
// without the other half, or -1 if there is none. Valid JSON has backslashes only in strings, each starting an escape.
func loneSurrogate(data []byte) int {
	for offset := 0; offset < len(data); offset++ {
		if data[offset] != '\\' {
			continue
		}

		unit, isUnit := escapedUnit(data, offset)
		if !isUnit {
			// Skip the escaped character, which may be a backslash
			offset++

			continue
		}

		if !utf16.IsSurrogate(unit) {
			offset += len(`\u0000`) - 1

			continue
		}

		low, isLow := escapedUnit(data, offset+len(`\u0000`))
		if unit >= lowSurrogates || !isLow || low < lowSurrogates || !utf16.IsSurrogate(low) {
			return offset
		}

		offset += len(`\u0000\u0000`) - 1
	}

	return -1
}

// lowSurrogates is the first low (trailing) surrogate. Every surrogate before it is high (leading).
const lowSurrogates = 0xDC00

// escapedUnit returns the UTF-16 code unit of the `\u` escape at an offset of valid JSON, if there is one there. The
// offset is in a string, or at its closing quote.
func escapedUnit(data []byte, offset int) (rune, bool) {
	if data[offset] != '\\' || data[offset+1] != 'u' {
		return 0, false
	}

	// Valid JSON has four hex digits after each `\u`
	unit, _ := strconv.ParseUint(string(data[offset+2:offset+len(`\u0000`)]), 16, 16)

	return rune(unit), true
}

// decimal is the base of JSON's numbers.
const decimal = 10

func parseValue(decoder *json.Decoder) (any, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrSyntax, err)
	}

	switch token := token.(type) {
	case json.Delim:
		if token == '[' {
			return parseArray(decoder)
		}

		return parseObject(decoder)
	case json.Number:
		if integer, ok := new(big.Int).SetString(token.String(), decimal); ok {
			return Integer(integer), nil
		}

		// Out of range is an infinity, which JSON.parse gives too
		number, _ := strconv.ParseFloat(token.String(), 64)

		return number, nil
	default:
		// nil, a bool or a string
		return token, nil
	}
}

func parseArray(decoder *json.Decoder) ([]Value, error) {
	values := []Value{}

	for decoder.More() {
		value, err := parseValue(decoder)
		if err != nil {
			return nil, err
		}

		values = append(values, value)
	}

	if err := closeDelim(decoder); err != nil {
		return nil, err
	}

	return values, nil
}

func parseObject(decoder *json.Decoder) (*Object, error) {
	object := NewObject()

	for decoder.More() {
		// A key: the decoder already rejected anything else
		key, _ := decoder.Token()

		value, err := parseValue(decoder)
		if err != nil {
			return nil, err
		}

		keyString, _ := key.(string)
		object.Set(keyString, value)
	}

	if err := closeDelim(decoder); err != nil {
		return nil, err
	}

	return object, nil
}

// closeDelim reads an array's or object's closing delimiter, failing when it is the other kind or the input ends first
// (which Go 1.24's decoder only reports here).
func closeDelim(decoder *json.Decoder) error {
	if _, err := decoder.Token(); err != nil {
		return fmt.Errorf("%w: %w", ErrSyntax, err)
	}

	return nil
}

// Stringify encodes a value as JavaScript's JSON.stringify does without indentation, for messages and documentation
// that should read the same as genever's. A non-finite number is null, as in JavaScript.
func Stringify(value Value) string {
	var builder strings.Builder

	stringify(&builder, value)

	return builder.String()
}

func stringify(builder *strings.Builder, value Value) {
	switch value := value.(type) {
	case bool:
		builder.WriteString(strconv.FormatBool(value))
	case int64:
		builder.WriteString(strconv.FormatInt(value, decimal))
	case float64:
		builder.WriteString(FormatNumber(value))
	case string:
		builder.WriteString(Quote(value))
	case []Value:
		stringifyArray(builder, value)
	case *Object:
		stringifyObject(builder, value)
	default:
		builder.WriteString("null")
	}
}

func stringifyArray(builder *strings.Builder, values []Value) {
	builder.WriteByte('[')

	for i, element := range values {
		if i > 0 {
			builder.WriteByte(',')
		}

		stringify(builder, element)
	}

	builder.WriteByte(']')
}

func stringifyObject(builder *strings.Builder, object *Object) {
	builder.WriteByte('{')

	for i, key := range object.keys {
		if i > 0 {
			builder.WriteByte(',')
		}

		builder.WriteString(Quote(key))
		builder.WriteByte(':')
		stringify(builder, object.values[key])
	}

	builder.WriteByte('}')
}

// Quote encodes a string as JSON.stringify does: only `"`, `\` and control characters are escaped, and lone
// surrogates can't occur in a Go string.
func Quote(text string) string {
	var builder strings.Builder

	builder.WriteByte('"')

	for _, char := range text {
		switch char {
		case '"', '\\':
			builder.WriteByte('\\')
			builder.WriteRune(char)
		case '\b':
			builder.WriteString(`\b`)
		case '\f':
			builder.WriteString(`\f`)
		case '\n':
			builder.WriteString(`\n`)
		case '\r':
			builder.WriteString(`\r`)
		case '\t':
			builder.WriteString(`\t`)
		default:
			if char < ' ' {
				fmt.Fprintf(&builder, `\u%04x`, char)
			} else {
				builder.WriteRune(char)
			}
		}
	}

	builder.WriteByte('"')

	return builder.String()
}

// Range of magnitudes JavaScript writes without an exponent.
const (
	smallestPlain = 1e-6
	largestPlain  = 1e21
)

// FormatNumber writes a number as JavaScript's Number.prototype.toString does: the shortest digits that read back
// as the same number, with an exponent only below 1e-6 or from 1e21.
func FormatNumber(number float64) string {
	if math.IsNaN(number) || math.IsInf(number, 0) {
		return "null"
	}

	if number == 0 {
		// Also -0, which JavaScript writes as 0
		return "0"
	}

	magnitude := math.Abs(number)
	if magnitude >= smallestPlain && magnitude < largestPlain {
		return strconv.FormatFloat(number, 'f', -1, 64)
	}

	// Go writes `1e-07` and `1e+21`, JavaScript `1e-7` and `1e+21`
	mantissa, exponent, _ := strings.Cut(strconv.FormatFloat(number, 'e', -1, 64), "e")
	sign, digits := exponent[:1], strings.TrimLeft(exponent[1:], "0")

	return mantissa + "e" + sign + digits
}

// Equal reports whether two values are the same JSON value: objects with the same keys and values, in any order.
func Equal(left, right Value) bool {
	switch left := left.(type) {
	case []Value:
		other, ok := right.([]Value)

		return ok && equalArrays(left, other)
	case *Object:
		other, ok := right.(*Object)

		return ok && equalObjects(left, other)
	default:
		return left == right
	}
}

func equalArrays(left, right []Value) bool {
	if len(left) != len(right) {
		return false
	}

	for i := range left {
		if !Equal(left[i], right[i]) {
			return false
		}
	}

	return true
}

func equalObjects(left, right *Object) bool {
	if left.Len() != right.Len() {
		return false
	}

	for key, value := range left.values {
		other, ok := right.values[key]
		if !ok || !Equal(value, other) {
			return false
		}
	}

	return true
}
