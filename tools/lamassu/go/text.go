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
	"unicode/utf8"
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
//
// A string holding a lone surrogate escape, or a byte that isn't UTF-8, is read as written rather than as U+FFFD, which
// encoding/json makes of it: a surrogate as the three bytes UTF-8's pattern would give it, which aren't valid UTF-8. So
// the checks see a string that isn't well-formed, where a decoder replacing it would hand them another, valid string
// (SPEC.md section 2, "Strings").
func parseJSON(data []byte) (any, error) {
	if !json.Valid(data) {
		return nil, shapeError("", "isn't one JSON value")
	}

	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()

	return (&jsonParser{decoder: decoder, data: data}).value("")
}

// jsonParser reads JSON text already known to be valid, so reading a token never fails.
type jsonParser struct {
	decoder *json.Decoder
	data    []byte
}

// token reads the next token, with a string read as written.
func (p *jsonParser) token() json.Token {
	start := p.decoder.InputOffset()
	token, _ := p.decoder.Token() // The text is valid JSON

	if _, isString := token.(string); isString {
		// The text since the last token is its separators, then the string
		raw := bytes.TrimLeft(p.data[start:p.decoder.InputOffset()], " \t\r\n,:")

		return stringAsWritten(raw[1:len(raw)-1], token)
	}

	return token
}

func (p *jsonParser) value(path string) (any, error) {
	token := p.token()

	switch token {
	case json.Delim('{'):
		return p.object(path)
	case json.Delim('['):
		return p.array(path)
	default:
		return token, nil
	}
}

func (p *jsonParser) object(path string) (any, error) {
	object := map[string]any{}

	for p.decoder.More() {
		key, _ := p.token().(string) // Inside an object the decoder only hands back keys as strings
		if _, ok := object[key]; ok {
			return nil, shapeError(path, "has %q twice: %v", key, errDuplicateKey)
		}

		value, err := p.value(path + "/" + pointerToken(key))
		if err != nil {
			return nil, err
		}

		object[key] = value
	}

	_, _ = p.decoder.Token() // The closing brace of valid JSON

	return object, nil
}

func (p *jsonParser) array(path string) (any, error) {
	array := []any{}

	for p.decoder.More() {
		value, err := p.value(path + "/" + strconv.Itoa(len(array)))
		if err != nil {
			return nil, err
		}

		array = append(array, value)
	}

	_, _ = p.decoder.Token() // The closing bracket of valid JSON

	return array, nil
}

// stringAsWritten is the string a JSON string's text (between its quotes) holds, keeping a lone surrogate escape as
// its three bytes and an invalid byte as itself. Text with neither is decoded, the token encoding/json read.
func stringAsWritten(text []byte, decoded json.Token) json.Token {
	if utf8.Valid(text) && !hasLoneSurrogate(text) {
		return decoded
	}

	var out []byte

	for index := 0; index < len(text); index++ {
		if text[index] != '\\' {
			out = append(out, text[index])

			continue
		}

		index++
		if text[index] != 'u' {
			out = append(out, unescaped[text[index]])

			continue
		}

		unit, pair, width := codeUnits(text[index+1:])
		if pair != 0 {
			out = utf8.AppendRune(out, utf16.DecodeRune(rune(unit), rune(pair)))
		} else {
			out = appendCodeUnit(out, unit)
		}

		index += width
	}

	return string(out)
}

// unescaped are the characters JSON's one-letter escapes stand for.
//
//nolint:gochecknoglobals // A table, never changed
var unescaped = map[byte]byte{'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}

// The widths, past its `u`, of a `\u` escape, and of a surrogate pair's two escapes.
const (
	escapeWidth = 4
	pairWidth   = escapeWidth + len(`\u`) + escapeWidth
)

// UTF-8's pattern for three bytes, which a lone surrogate is written in: a lead byte, then two continuation bytes of
// six bits each.
const (
	leadOfThree      = 0xE0
	leadShift        = 12
	continuation     = 0x80
	continuationBits = 0x3F
	continuationSize = 6
)

// codeUnits reads the code unit of a `\u` escape whose hex digits text starts with, and the low surrogate after it
// when it is a high surrogate followed by one, with the number of bytes read past the `u`.
func codeUnits(text []byte) (uint16, uint16, int) {
	unit := hexUnit(text)
	if !utf16.IsSurrogate(rune(unit)) || unit >= 0xDC00 || len(text) < pairWidth || text[4] != '\\' ||
		text[5] != 'u' {
		return unit, 0, escapeWidth
	}

	low := hexUnit(text[escapeWidth+2:])
	if low < 0xDC00 || low > 0xDFFF {
		return unit, 0, escapeWidth
	}

	return unit, low, pairWidth
}

func hexUnit(text []byte) uint16 {
	unit, _ := strconv.ParseUint(string(text[:escapeWidth]), 16, 16) // Valid JSON has four hex digits after a `\u`

	return uint16(unit)
}

// appendCodeUnit appends a code unit as UTF-8, and a lone surrogate by UTF-8's pattern, as three bytes that aren't
// valid UTF-8.
func appendCodeUnit(out []byte, unit uint16) []byte {
	if !utf16.IsSurrogate(rune(unit)) {
		return utf8.AppendRune(out, rune(unit))
	}

	return append(out, leadOfThree|byte(unit>>leadShift), continuation|byte(unit>>continuationSize&continuationBits),
		continuation|byte(unit&continuationBits))
}

// hasLoneSurrogate reports whether a JSON string's text has a `\u` escape of a surrogate that isn't half of a pair.
func hasLoneSurrogate(text []byte) bool {
	for index := 0; index < len(text); index++ {
		if text[index] != '\\' {
			continue
		}

		index++
		if text[index] != 'u' {
			continue
		}

		unit, pair, width := codeUnits(text[index+1:])
		if utf16.IsSurrogate(rune(unit)) && pair == 0 {
			return true
		}

		index += width
	}

	return false
}

// jsonText writes a value as JSON for a message. Values the gate holds are always plain JSON values.
func jsonText(value any) string {
	data, _ := json.Marshal(value) //nolint:errchkjson // Plain JSON values always marshal

	return string(data)
}
