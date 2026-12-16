package lamassu

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

// maxSafeInteger is 2^53 - 1, the largest integer every JSON parser reads exactly (SPEC.md section 2, "Numbers").
const maxSafeInteger = 1<<53 - 1

// isBlank reports whether a string holds nothing but white space: exactly Unicode's White_Space property, spelled
// out because each language's trim function removes a different set (SPEC.md section 2, "Strings").
func isBlank(value string) bool {
	return strings.IndexFunc(value, func(char rune) bool { return !isWhiteSpace(char) }) == -1
}

func isWhiteSpace(char rune) bool {
	switch {
	case char >= '\t' && char <= '\r', char == ' ', char == '\u0085', char == ' ', char == ' ':
		return true
	case char >= ' ' && char <= ' ', char == ' ', char == ' ', char == ' ':
		return true
	default:
		return char == ' ' || char == '　'
	}
}

// byCodeUnit orders strings by UTF-16 code units, the order every walk over a JSON object goes (SPEC.md section 2).
// It differs from Go's byte order only between characters from U+E000 on and those past U+FFFF.
func byCodeUnit(left, right string) int {
	return slices.Compare(utf16.Encode([]rune(left)), utf16.Encode([]rune(right)))
}

// sortedKeys returns an object's names in code-unit order.
func sortedKeys[V any](object map[string]V) []string {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}

	slices.SortFunc(keys, byCodeUnit)

	return keys
}

// pointerToken escapes a name as a JSON pointer reference token (RFC 6901): `~` as `~0`, `/` as `~1`.
func pointerToken(name string) string {
	return strings.ReplaceAll(strings.ReplaceAll(name, "~", "~0"), "/", "~1")
}

// safeInteger reads a number as SPEC.md section 2 does: the nearest IEEE 754 double, an integer when it is whole and
// safe, however it is written. It takes what encoding/json decodes (float64, [json.Number]) and Go's integer types.
func safeInteger(value any) (int64, bool) {
	switch number := value.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(string(number), 64)

		return wholeFloat(parsed, err == nil)
	case float64:
		return wholeFloat(number, true)
	case float32:
		return wholeFloat(float64(number), true)
	default:
		reflected := reflect.ValueOf(value)
		if reflected.CanInt() {
			return safeInt64(reflected.Int())
		}

		if reflected.CanUint() {
			return safeUint64(reflected.Uint())
		}

		return 0, false
	}
}

func wholeFloat(number float64, ok bool) (int64, bool) {
	if !ok || number != math.Trunc(number) || math.Abs(number) > maxSafeInteger {
		return 0, false
	}

	return int64(number), true
}

func safeInt64(number int64) (int64, bool) {
	return number, number >= -maxSafeInteger && number <= maxSafeInteger
}

func safeUint64(number uint64) (int64, bool) {
	if number > maxSafeInteger {
		return 0, false
	}

	return int64(number), true
}

// errDuplicateKey reports an object holding a key twice, found while parsing JSON text (SPEC.md section 2, "Duplicate
// keys").
var errDuplicateKey = errors.New("duplicate key")

// parseJSON parses JSON text to the values encoding/json decodes into `any`, numbers as [json.Number], rejecting an
// object with a key twice: a shape error at that object, before anything else is checked (SPEC.md section 2). Text
// that isn't one JSON value is a shape error of the whole document.
func parseJSON(data []byte) (any, error) {
	if !json.Valid(data) {
		return nil, shapeError("", "isn't one JSON value")
	}

	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()

	return parseValue(decoder, "")
}

// parseValue reads the next value of text already known to be valid JSON, so reading a token never fails.
func parseValue(decoder *json.Decoder, path string) (any, error) {
	token, _ := decoder.Token() // The text is valid JSON

	switch token {
	case json.Delim('{'):
		return parseObject(decoder, path)
	case json.Delim('['):
		return parseArray(decoder, path)
	default:
		return token, nil
	}
}

func parseObject(decoder *json.Decoder, path string) (any, error) {
	object := map[string]any{}

	for decoder.More() {
		token, _ := decoder.Token() // The text is valid JSON

		key, _ := token.(string) // Inside an object the decoder only hands back keys as strings
		if _, ok := object[key]; ok {
			return nil, shapeError(path, "has %q twice: %v", key, errDuplicateKey)
		}

		value, err := parseValue(decoder, path+"/"+pointerToken(key))
		if err != nil {
			return nil, err
		}

		object[key] = value
	}

	_, _ = decoder.Token() // The closing brace of valid JSON

	return object, nil
}

func parseArray(decoder *json.Decoder, path string) (any, error) {
	array := []any{}

	for decoder.More() {
		value, err := parseValue(decoder, path+"/"+strconv.Itoa(len(array)))
		if err != nil {
			return nil, err
		}

		array = append(array, value)
	}

	_, _ = decoder.Token() // The closing bracket of valid JSON

	return array, nil
}

// jsonText writes a value as JSON for a message. Values the gate holds are always plain JSON values.
func jsonText(value any) string {
	data, _ := json.Marshal(value) //nolint:errchkjson // Plain JSON values always marshal

	return string(data)
}
