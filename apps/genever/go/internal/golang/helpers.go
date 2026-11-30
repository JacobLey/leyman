package golang

// A helper is code a generated file includes when its types use it, so the file has no dependency on genever.
type helper struct {
	// imports the helper's code uses.
	imports []string
	code    string
}

// Go names the generator writes in more than one place.
const (
	goString   = "string"
	goBool     = "bool"
	goFloat    = "float64"
	importJSON = "encoding/json"
	importFmt  = "fmt"
)

// Helper names, as types and functions of the generated package.
const (
	helperOptional = "Optional"
	helperNull     = "Null"
	helperNever    = "Never"
	helperKind     = "geneverKind"
	helperExtra    = "geneverExtra"
	helperWith     = "geneverWithExtra"
	helperReadKeys = "geneverReadKeys"
	helperExact    = "geneverExact"
	helperClosed   = "geneverClosed"
	helperPick     = "geneverPick"
	helperTuple    = "geneverTuple"
	helperNoMatch  = "geneverNoMatch"
	helperStatus   = "geneverStatusKey"
)

//nolint:gochecknoglobals // Never changed, and only read to write files
var helpers = map[string]helper{
	helperOptional: {
		imports: []string{importJSON},
		code: `// Optional is a property that may be absent: Set is false when it is. A field of this type is tagged ` +
			"`omitzero`" + `, so an absent property is left out, and a present one is written even if it is null.
type Optional[T any] struct {
	Value T
	Set   bool
}

// OptionalOf returns a present Optional of a value.
func OptionalOf[T any](value T) Optional[T] {
	return Optional[T]{Value: value, Set: true}
}

// IsZero reports whether the property is absent.
func (o Optional[T]) IsZero() bool {
	return !o.Set
}

// MarshalJSON writes the value.
func (o Optional[T]) MarshalJSON() ([]byte, error) {
	return json.Marshal(o.Value)
}

// UnmarshalJSON reads the value of a present property.
func (o *Optional[T]) UnmarshalJSON(data []byte) error {
	o.Set = true
	return json.Unmarshal(data, &o.Value)
}`,
	},
	helperNull: {
		imports: []string{"errors"},
		code: `// Null is the value null.
type Null struct{}

// MarshalJSON writes null.
func (Null) MarshalJSON() ([]byte, error) {
	return []byte("null"), nil
}

// UnmarshalJSON reads null, and nothing else.
func (*Null) UnmarshalJSON(data []byte) error {
	if string(data) != "null" {
		return errors.New("genever: expected null")
	}
	return nil
}`,
	},
	helperNever: {
		imports: []string{"errors"},
		code: `// Never is a value the schema never accepts: it can't be written or read.
type Never struct{}

// MarshalJSON always fails.
func (Never) MarshalJSON() ([]byte, error) {
	return nil, errors.New("genever: the schema accepts no value here")
}

// UnmarshalJSON always fails.
func (*Never) UnmarshalJSON([]byte) error {
	return errors.New("genever: the schema accepts no value here")
}`,
	},
	helperKind: {
		imports: []string{"bytes"},
		code: `// geneverKind returns the kind of a JSON value by its first byte: n(ull), b(oolean), f (a number), s(tring),
// a(rray) or o(bject).
func geneverKind(data []byte) byte {
	data = bytes.TrimLeft(data, " \t\r\n")
	if len(data) == 0 {
		return 0
	}
	switch data[0] {
	case 'n':
		return 'n'
	case 't', 'f':
		return 'b'
	case '"':
		return 's'
	case '[':
		return 'a'
	case '{':
		return 'o'
	}
	return 'f'
}`,
	},
	helperExtra: {
		imports: []string{importJSON},
		code: `// geneverExtra reads the properties of an object other than the known ones.
func geneverExtra[V any](data []byte, known ...string) (map[string]V, error) {
	var all map[string]json.RawMessage
	if err := json.Unmarshal(data, &all); err != nil {
		return nil, err
	}
	for _, key := range known {
		delete(all, key)
	}
	if len(all) == 0 {
		return nil, nil
	}
	extra := make(map[string]V, len(all))
	for key, raw := range all {
		var value V
		if err := json.Unmarshal(raw, &value); err != nil {
			return nil, err
		}
		extra[key] = value
	}
	return extra, nil
}`,
	},
	helperWith: {
		imports: []string{importJSON},
		code: `// geneverWithExtra adds other properties to an object's JSON.
func geneverWithExtra[V any](object []byte, extra map[string]V) ([]byte, error) {
	if len(extra) == 0 {
		return object, nil
	}
	more, err := json.Marshal(extra)
	if err != nil {
		return nil, err
	}
	if len(object) == 2 {
		return more, nil
	}
	return append(append(object[:len(object)-1:len(object)-1], ','), more[1:]...), nil
}`,
	},
	helperExact: {
		imports: []string{importJSON},
		code: `// geneverExact reads an object into target, a struct, by its fields' exact keys, as encoding/json also reads a key
// that differs from a field's only in case into the field.
func geneverExact(data []byte, target any, keys ...string) error {
	var all map[string]json.RawMessage
	if err := json.Unmarshal(data, &all); err != nil {
		return err
	}
	if all == nil {
		return nil
	}
	exact := make(map[string]json.RawMessage, len(keys))
	for _, key := range keys {
		if raw, ok := all[key]; ok {
			exact[key] = raw
		}
	}
	data, err := json.Marshal(exact)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, target)
}`,
	},
	helperClosed: {
		imports: []string{importJSON, importFmt, "slices"},
		code: `// geneverClosed reads an object into target, a struct with a field for each of keys, and fails on any other key, as
// the object has no other properties. Every key read is one of a field, so encoding/json reads none into a field of
// a key that differs only in case.
func geneverClosed(data []byte, target any, keys ...string) error {
	var all map[string]json.RawMessage
	if err := json.Unmarshal(data, &all); err != nil {
		return err
	}
	for key := range all {
		if !slices.Contains(keys, key) {
			return fmt.Errorf("genever: unknown property %q", key)
		}
	}
	return json.Unmarshal(data, target)
}`,
	},
	helperReadKeys: {
		imports: []string{importJSON},
		code: `// geneverReadKeys reads the values of an object's keys into targets, one per key, in order. A target is left as it
// is when its key is absent.
func geneverReadKeys(data []byte, keys []string, targets ...any) error {
	var all map[string]json.RawMessage
	if err := json.Unmarshal(data, &all); err != nil {
		return err
	}
	for i, key := range keys {
		if raw, ok := all[key]; ok {
			if err := json.Unmarshal(raw, targets[i]); err != nil {
				return err
			}
		}
	}
	return nil
}`,
	},
	helperPick: {
		imports: nil,
		code: `// geneverVariant is what geneverPick knows of an object variant of a union: the keys it requires and declares, and
// whether it has no other properties.
type geneverVariant struct {
	required []string
	known    []string
	closed   bool
}

// geneverPick orders the variants of a union of objects that may hold an object's keys: those with every key they
// require, and every key of the object if closed. The one declaring the most of the keys comes first (the first of
// them on a tie), then the others in the order they are declared, to try in turn when one fails to decode.
func geneverPick[V any](keys map[string]V, variants ...geneverVariant) []int {
	var order []int
	best, bestCount := -1, -1
	for i, variant := range variants {
		count := 0
		for _, key := range variant.known {
			if _, ok := keys[key]; ok {
				count++
			}
		}
		if variant.closed && count < len(keys) {
			continue
		}
		hasRequired := true
		for _, key := range variant.required {
			if _, ok := keys[key]; !ok {
				hasRequired = false
			}
		}
		if !hasRequired {
			continue
		}
		if count > bestCount {
			best, bestCount = len(order), count
		}
		order = append(order, i)
	}
	if best > 0 {
		first := order[best]
		copy(order[1:best+1], order[:best])
		order[0] = first
	}
	return order
}`,
	},
	helperTuple: {
		imports: []string{importJSON, importFmt},
		code: `// geneverTuple reads a JSON array of at least min items, and at most max unless max is negative.
func geneverTuple(data []byte, min, max int) ([]json.RawMessage, error) {
	var items []json.RawMessage
	if err := json.Unmarshal(data, &items); err != nil {
		return nil, err
	}
	if len(items) < min || (max >= 0 && len(items) > max) {
		return nil, fmt.Errorf("genever: %d items, where the tuple has %d to %d", len(items), min, max)
	}
	return items, nil
}`,
	},
	helperNoMatch: {
		imports: []string{importFmt},
		code: `// geneverNoMatch is the error of a union no variant of which can hold a value.
func geneverNoMatch(union string) error {
	return fmt.Errorf("genever: no variant of %s holds the value", union)
}`,
	},
	helperStatus: {
		imports: []string{"slices", "strconv"},
		code: `// geneverStatusKey is the key of an operation's responses that documents the response of a status, of keys: the
// status itself, such as "404", else its range, such as "4XX", else "default", as OpenAPI picks one
// (https://spec.openapis.org/oas/v3.1.1.html#responses-object). It is "" when none does, or the status is not 100 to
// 599, the codes RFC 9110 defines (https://www.rfc-editor.org/rfc/rfc9110#section-15).
func geneverStatusKey(status int, keys ...string) string {
	if status < 100 || status > 599 {
		return ""
	}
	for _, key := range []string{strconv.Itoa(status), strconv.Itoa(status/100) + "XX", "default"} {
		if slices.Contains(keys, key) {
			return key
		}
	}
	return ""
}`,
	},
}
