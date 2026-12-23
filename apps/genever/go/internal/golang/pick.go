package golang

// pickCode is the code of geneverPick, which needs the geneverShapes of the file's unions.
//
// It parses a value once and compares it with each shape of a union once, however deep and however many of its branches
// hold the union again, so its time is linear in the value's size. Trying to decode into each variant in turn is
// exponential in the depth, and takes a variant whose fields encoding/json leaves at zero for a null or absent key.
const pickCode = `// geneverShape is what the values of a type look like.
type geneverShape struct {
	// kind of the values, as geneverKind returns it, or 0 for a union, or for any value.
	kind byte
	// isInteger is whether a number has to be an int64.
	isInteger bool
	// literals are the only values, unless there are none. A number is a float64, or an int64 if that would round it.
	literals []any
	// fields are the properties of an object.
	fields []geneverField
	// items are the shapes of the first items of an array, of which it has at least required.
	items    []string
	required int
	// other is the shape of the other properties or items, or "" when a value has none.
	other string
	// variants are the shapes of a union, not nil even when it has none.
	variants []string
}

// geneverField is a property of an object: its key, and the name of its shape.
type geneverField struct {
	key, shape string
	isRequired bool
}

// geneverNode is a parsed JSON value.
type geneverNode struct {
	kind byte
	// scalar is a string, number or boolean.
	scalar any
	object map[string]*geneverNode
	array  []*geneverNode
	// picked are the variants found for the unions the value was compared with, by shape.
	picked map[string]geneverPicked
}

// geneverPicked is the variant of a union that fits a value best.
type geneverPicked struct {
	variant int
	// declared is the number of an object's keys the variant declares.
	declared int
	// misfit says why no variant fits, or is "".
	misfit string
}

// geneverPick returns the position of the variant of a union, of a shape, that a value fits: the one declaring the most
// of an object's keys, or the first of those.
func geneverPick(data []byte, union, shape string) (int, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return 0, err
	}
	picked := geneverRead(value).pick(shape)
	if picked.misfit != "" {
		return 0, fmt.Errorf("genever: no variant of %s holds the value: #%s", union, picked.misfit)
	}
	return picked.variant, nil
}

func geneverRead(value any) *geneverNode {
	switch value := value.(type) {
	case nil:
		return &geneverNode{kind: 'n'}
	case bool:
		return &geneverNode{kind: 'b', scalar: value}
	case string:
		return &geneverNode{kind: 's', scalar: value}
	case []any:
		node := &geneverNode{kind: 'a', array: make([]*geneverNode, len(value))}
		for i, item := range value {
			node.array[i] = geneverRead(item)
		}
		return node
	case map[string]any:
		node := &geneverNode{kind: 'o', object: make(map[string]*geneverNode, len(value))}
		for key, item := range value {
			node.object[key] = geneverRead(item)
		}
		return node
	}
	return &geneverNode{kind: 'f', scalar: value}
}

// pick finds the variant of a union that the value fits, or else the one it is closest to.
func (n *geneverNode) pick(name string) geneverPicked {
	if picked, ok := n.picked[name]; ok {
		return picked
	}
	best := geneverPicked{misfit: " has a value, where the schema accepts none"}
	for i, variant := range geneverShapes[name].variants {
		next := geneverPicked{variant: i, declared: n.declared(variant), misfit: n.misfit(variant)}
		fits, fit := next.misfit == "", best.misfit == ""
		if i == 0 || (fits && !fit) || (fits == fit && next.declared > best.declared) {
			best = next
		}
	}
	if n.picked == nil {
		n.picked = map[string]geneverPicked{}
	}
	n.picked[name] = best
	return best
}

// declared counts the object's keys that a shape declares, or is -1 when the value is of another kind.
func (n *geneverNode) declared(name string) int {
	shape := geneverShapes[name]
	if shape.variants != nil {
		return n.pick(name).declared
	}
	if shape.kind != 0 && shape.kind != n.kind {
		return -1
	}
	count := 0
	for _, field := range shape.fields {
		if n.object[field.key] != nil {
			count++
		}
	}
	return count
}

// misfit says why the value isn't of a shape, after a JSON Pointer to the part that isn't, or is "" when it is.
func (n *geneverNode) misfit(name string) string {
	shape := geneverShapes[name]
	if shape.variants != nil {
		return n.pick(name).misfit
	}
	if shape.kind == 0 {
		return ""
	}
	if shape.kind != n.kind {
		return " is " + geneverKindName(n.kind) + ", not " + geneverKindName(shape.kind)
	}
	switch n.kind {
	case 'a':
		return n.misfitItem(shape)
	case 'o':
		return n.misfitProperty(shape)
	}
	scalar := n.scalar
	if number, ok := scalar.(json.Number); ok {
		float, err := number.Float64()
		if err != nil {
			return " is out of the range of a float64"
		}
		scalar = float
		integer, err := number.Int64()
		if err == nil && (float >= 1<<63 || int64(float) != integer) {
			scalar = integer
		}
		if err != nil && shape.isInteger {
			return " is not an int64"
		}
	}
	if len(shape.literals) > 0 && !slices.Contains(shape.literals, scalar) {
		return " is not one of the values of the schema"
	}
	return ""
}

func (n *geneverNode) misfitItem(shape geneverShape) string {
	if len(n.array) < shape.required {
		return " has too few items"
	}
	for i, item := range n.array {
		name := shape.other
		if i < len(shape.items) {
			name = shape.items[i]
		}
		if name == "" {
			return " has too many items"
		}
		if misfit := item.misfit(name); misfit != "" {
			return "/" + strconv.Itoa(i) + misfit
		}
	}
	return ""
}

func (n *geneverNode) misfitProperty(shape geneverShape) string {
	others := len(n.object)
	for _, field := range shape.fields {
		value := n.object[field.key]
		if value == nil {
			if field.isRequired {
				return " has no " + strconv.Quote(field.key)
			}
			continue
		}
		others--
		if misfit := value.misfit(field.shape); misfit != "" {
			return geneverPointer(field.key) + misfit
		}
	}
	if others == 0 || shape.other == "any" {
		return ""
	}
	keys := make([]string, 0, len(n.object))
	for key := range n.object {
		if !slices.ContainsFunc(shape.fields, func(field geneverField) bool { return field.key == key }) {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		if shape.other == "" {
			return " has the unknown property " + strconv.Quote(key)
		}
		if misfit := n.object[key].misfit(shape.other); misfit != "" {
			return geneverPointer(key) + misfit
		}
	}
	return ""
}

// geneverPointer is a key as a part of a JSON Pointer.
func geneverPointer(key string) string {
	return "/" + strings.ReplaceAll(strings.ReplaceAll(key, "~", "~0"), "/", "~1")
}

func geneverKindName(kind byte) string {
	switch kind {
	case 'n':
		return "null"
	case 'b':
		return "a boolean"
	case 'f':
		return "a number"
	case 's':
		return "a string"
	case 'a':
		return "an array"
	}
	return "an object"
}`
