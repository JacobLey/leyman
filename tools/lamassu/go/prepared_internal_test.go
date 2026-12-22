package lamassu

import (
	"maps"
	"math/rand/v2"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// A prepared row held, entry by entry, to the plain maps it stands for, over generated rows of every column type: what
// rules read of each column (also of one the row's columns leave out, and after an update), its key and key id, the
// errors a bad row gives, and every map built from it where it leaves the gate (a returned row, a verdict's key, a
// code rule's row and audited key, an update's changed columns).

type namedID string

// compactResource has every column type, nullable and not, and a key whose columns don't come first in code-unit
// order, so a row of every column (as writes read one) doesn't start with its key.
//
//nolint:exhaustruct_v5 // The policy leaves out what it doesn't use
func compactResource(t *testing.T) *compiledResource {
	t.Helper()

	policy, err := DefinePolicy(BuildPolicy(PolicyInput{
		Subject: TypeString,
		Resources: map[string]ResourceInput{"item": {
			Key: []string{"k", "a"},
			Columns: map[string]ValueType{
				"a": "integer", "k": "string", "s": "string?", "i": "integer?", "b": "boolean", "bn": "boolean?",
				"t": "timestamp", "tn": "timestamp?", "ss": "set<string>", "si": "set<integer>?",
			},
			Views: map[string]ViewInput{"card": {
				Columns: []string{"k", "a"}, Allow: []Rule{{Name: "all", Condition: Constant(true)}},
			}},
		}},
	}), nil)
	if err != nil {
		t.Fatal(err)
	}

	return policy.resources["item"]
}

// compactScalar is a valid scalar of a type, in one of the Go forms a gate takes for it.
func compactScalar(random *rand.Rand, scalar string) any {
	number := random.IntN(2000) - 1000

	switch scalar {
	case scalarString:
		return pickOf[any](random, "v"+strconv.Itoa(number), namedID("n"+strconv.Itoa(number%7)), "", "é")
	case scalarBoolean:
		return random.IntN(2) == 0
	case scalarTimestamp:
		return pickOf[any](random, time.UnixMilli(int64(number)).Add(time.Duration(random.IntN(999999))),
			int64(number), float64(number))
	}

	return pickOf[any](random, number, int64(number), float64(number), int32(-5), uint8(9))
}

// compactSet is a valid set of a type, as a slice or array of the caller's type, possibly with duplicates.
func compactSet(random *rand.Rand, scalar string) any {
	elements := make([]any, random.IntN(4))
	for index := range elements {
		elements[index] = compactScalar(random, scalar)
	}

	if scalar == scalarInteger {
		ints := make([]int64, len(elements))
		for index := range ints {
			ints[index] = int64(random.IntN(5))
		}

		return pickOf[any](random, ints, []int{1, 1, 2}, []any{int64(3), float64(4)}, []int(nil))
	}

	strs := make([]string, len(elements))
	for index := range strs {
		strs[index] = "e" + strconv.Itoa(random.IntN(5))
	}

	return pickOf[any](random, strs, [2]string{"x", "x"}, []any{"y", namedID("z")}, []string{})
}

// compactValue is a value of a column for a generated row, and whether the row has the column: mostly valid, and now
// and then missing, null or of the wrong type.
func compactValue(random *rand.Rand, typ *valueType) (any, bool) {
	switch random.IntN(40) {
	case 0:
		return nil, false
	case 1:
		return pickOf[any](random, 1.5, "\xff", []any{true}, map[string]any{}), true
	case 2, 3:
		if !typ.nullable && random.IntN(2) == 0 {
			return nil, true
		}
	}

	if typ.nullable && random.IntN(5) == 0 {
		return nil, true
	}

	if typ.kind == setType {
		return compactSet(random, typ.scalar), true
	}

	return compactScalar(random, typ.scalar), true
}

func compactRow(random *rand.Rand, resource *compiledResource, valid bool) map[string]any {
	row := map[string]any{}

	for _, column := range resource.columnNames {
		value, present := compactValue(random, resource.columns[column])
		for valid {
			if _, message := checkValue(resource.columns[column], value, present); message == "" {
				break
			}

			value, present = compactValue(random, resource.columns[column])
		}

		if present {
			row[column] = value
		}
	}

	return row
}

// compactColumns are the columns a call might read: the key, wherever it falls, among some other columns.
func compactColumns(random *rand.Rand, resource *compiledResource) []string {
	switch random.IntN(4) {
	case 0:
		return resource.columnNames
	case 1:
		return resource.key
	}

	columns := []string{}

	for _, index := range random.Perm(len(resource.columnNames)) {
		column := resource.columnNames[index]
		if slices.Contains(resource.key, column) || random.IntN(2) == 0 {
			columns = append(columns, column)
		}
	}

	if random.IntN(2) == 0 {
		// Key first, as a call reads a row
		slices.SortStableFunc(columns, func(left, right string) int {
			return boolOrder(slices.Contains(resource.key, right)) - boolOrder(slices.Contains(resource.key, left))
		})
	}

	return columns
}

func boolOrder(value bool) int {
	if value {
		return 1
	}

	return 0
}

// someOf are some of the columns, in random order.
func someOf(random *rand.Rand, columns []string) []string {
	out := []string{}

	for _, index := range random.Perm(len(columns)) {
		if random.IntN(2) == 0 {
			out = append(out, columns[index])
		}
	}

	return out
}

//nolint:ireturn // A pick is of the items' own type
func pickOf[T any](random *rand.Rand, items ...T) T {
	return items[random.IntN(len(items))]
}

// plainRow is a row read as maps: what rules read of each column, each column as given, the key, its id, and the
// error the row gives.
type plainRow struct {
	values   map[string]any
	snapshot map[string]any
	key      map[string]any
	keyID    string
	err      string
}

func plainPrepare(resource *compiledResource, row map[string]any, columns []string) plainRow {
	out := plainRow{values: map[string]any{}, snapshot: map[string]any{}, key: map[string]any{}, keyID: "", err: ""}

	for _, column := range columns {
		value, present := row[column]

		read, message := checkValue(resource.columns[column], value, present)
		if message != "" {
			out.err = rowError(resource.name, column, message).Error()

			return out
		}

		out.values[column], out.snapshot[column] = read.value, read.raw
	}

	keyValues := make([]any, len(resource.key))
	for index, column := range resource.key {
		out.key[column], keyValues[index] = out.values[column], out.values[column]
	}

	out.keyID = idOf(keyValues)

	return out
}

func plainPick(row map[string]any, columns []string) map[string]any {
	out := map[string]any{}
	for _, column := range columns {
		out[column] = row[column]
	}

	return out
}

func plainOutput(snapshot map[string]any, mine []*unit, required int) map[string]any {
	out := map[string]any{}

	for _, decided := range mine[:required] {
		if decided.decided.decision != DecisionAllow {
			return nil
		}

		for _, column := range decided.view.columns {
			out[column] = snapshot[column]
		}
	}

	views := map[string]Grant{}

	for _, decided := range mine[required:] {
		grant := Grant{Granted: decided.decided.decision == DecisionAllow, Value: nil}
		if grant.Granted {
			grant.Value = plainPick(snapshot, decided.view.columns)
		}

		views[decided.view.name] = grant
	}

	out[keyViews] = views

	return out
}

// The ways the tests reach a prepared row.

func compactPrepare(resource *compiledResource, row map[string]any, columns []string) (*prepared, error) {
	return prepare(newLayout(resource, columns), row, rowFailure(resource.name))
}

func compactRead(resource *compiledResource, row *prepared, column string, after bool) any {
	arg := argument{
		from: fromColumn, column: column, index: resource.index[column], tier: 0, field: "", hasField: false, value: nil,
	}
	if after {
		arg.from = fromAfter
	}

	return (&env{evaluation: nil, row: row, context: RuleContext{Now: 0, Subject: nil}}).read(arg).value
}

func compactKey(row *prepared) map[string]any {
	return row.key()
}

func compactSnapshot(row *prepared, columns []string) map[string]any {
	return row.pick(columns)
}

func compactChanged(resource *compiledResource, before, after *prepared, patch map[string]any) map[string]any {
	_ = resource

	entry := &writeEntry{
		key: nil, before: before, after: after, set: changedColumns(before, after, patch), planner: nil, allowed: nil,
	}

	return entry.setOf()
}

func errorText(err error) string {
	if err == nil {
		return ""
	}

	return err.Error()
}

func TestPreparedRowsMatchMaps(t *testing.T) {
	t.Parallel()

	resource := compactResource(t)
	random := rand.New(rand.NewPCG(20261221, 1)) //nolint:gosec // Seeded, so every run draws the same

	for range 3000 {
		row, columns := compactRow(random, resource, random.IntN(3) > 0), compactColumns(random, resource)
		want := plainPrepare(resource, row, columns)

		got, err := compactPrepare(resource, row, columns)
		if errorText(err) != want.err {
			t.Fatalf("%v over %v: got error %q, want %q", row, columns, errorText(err), want.err)
		}

		if err != nil {
			continue
		}

		checkPrepared(t, resource, random, got, want)
	}
}

// TestLoadedRowsMatchMaps holds the memo's copy of a loaded row to the map the loader answered, over the same rows: a
// column missing, null or of the wrong type gives the same error, only when a call reads it, and changing the
// loader's map afterwards changes nothing read.
func TestLoadedRowsMatchMaps(t *testing.T) {
	t.Parallel()

	resource := compactResource(t)
	random := rand.New(rand.NewPCG(20261221, 3)) //nolint:gosec // Seeded, so every run draws the same

	for range 3000 {
		row, columns := compactRow(random, resource, random.IntN(3) > 0), compactColumns(random, resource)
		want := plainPrepare(resource, row, columns)
		loaded := copyColumns(resource, row)

		// A set of its type is copied; a value of another type is kept as given, for the error naming it
		for column, value := range row {
			_, message := checkValue(resource.columns[column], value, true)
			if set := reflect.ValueOf(value); message == "" && set.Kind() == reflect.Slice && set.Len() > 0 {
				set.Index(0).SetZero()
			}
		}

		clear(row)

		checkKeyID(t, resource, loaded)

		got, err := prepareLoaded(newLayout(resource, columns), loaded)

		wantErr := strings.Replace(want.err, "row error: item.", "loader error: loader item: ", 1)
		if errorText(err) != wantErr {
			t.Fatalf("%v over %v: got error %q, want %q", loaded, columns, errorText(err), wantErr)
		}

		if err != nil {
			continue
		}

		checkPrepared(t, resource, random, got, want)
	}
}

// checkKeyID holds a loaded row's key id to that of the row prepared, "" when the key can't be.
func checkKeyID(t *testing.T, resource *compiledResource, loaded loadedRow) {
	t.Helper()

	want := ""
	if key, err := prepareLoaded(resource.keyOnly, loaded); err == nil {
		want = key.keyID
	}

	if got := keyIDOf(resource, loaded); got != want {
		t.Fatalf("%v has key id %q, want %q", loaded, got, want)
	}
}

func checkPrepared(t *testing.T, resource *compiledResource, random *rand.Rand, got *prepared, want plainRow) {
	t.Helper()

	if got.keyID != want.keyID || !reflect.DeepEqual(compactKey(got), want.key) {
		t.Fatalf("key %v (%q), want %v (%q)", compactKey(got), got.keyID, want.key, want.keyID)
	}

	// A column the row's columns leave out reads as null, as a map without it does
	for _, column := range resource.columnNames {
		if read := compactRead(resource, got, column, false); !reflect.DeepEqual(read, want.values[column]) {
			t.Fatalf("%s reads %#v, want %#v", column, read, want.values[column])
		}
	}

	snapshot := someOf(random, resource.columnNames)
	if picked := compactSnapshot(got, snapshot); !reflect.DeepEqual(picked, plainPick(want.snapshot, snapshot)) {
		t.Fatalf("%v as given: %#v, want %#v", snapshot, picked, plainPick(want.snapshot, snapshot))
	}

	checkOutput(t, random, got, want)
	checkCodeRow(t, resource, random, got, want)
}

// checkOutput holds the row a caller gets, and a verdict's key, to the maps.
func checkOutput(t *testing.T, random *rand.Rand, got *prepared, want plainRow) {
	t.Helper()

	present := slices.Collect(func(yield func(string) bool) {
		for column := range want.snapshot {
			if !yield(column) {
				return
			}
		}
	})
	slices.Sort(present)

	mine := make([]*unit, 1+random.IntN(3))
	views := make([]*compiledView, 0, len(mine))

	for index := range mine {
		view := &compiledView{
			resource: "item", name: "v" + strconv.Itoa(index), id: "item.v" + strconv.Itoa(index),
			columns: someOf(random, present), allow: nil, deny: nil, boundary: nil,
		}
		views = append(views, view)
		mine[index] = &unit{
			row: got, view: view, denies: nil, allows: nil, unsafeDeny: false, unsafeAllow: false, allowHeld: nil,
			decided: &decision{
				decision: pickOf(random, DecisionAllow, DecisionAllow, DecisionDeny), definite: true, tier: 0,
				decidedBy: DecidedBy{Kind: DecidedByNoAllow, Rule: ""},
			},
			resource: "item",
		}
	}

	required := 1 + random.IntN(len(mine))
	plain := plainOutput(want.snapshot, mine, required)

	allowed := allowedOf(mine, make([]bool, len(mine)))
	if out := output(got, views, allowed, required); !reflect.DeepEqual(out, plain) {
		t.Fatalf("output %#v, want %#v", out, plain)
	}

	// As an approval builds it once applied
	entry := &writeEntry{
		key: nil, before: nil, after: got, set: nil, allowed: allowed,
		planner: &planner{resource: nil, writes: nil, required: views[:required], optional: views[required:]},
	}
	if out := entry.output(); !reflect.DeepEqual(out, plain) {
		t.Fatalf("output once applied %#v, want %#v", out, plain)
	}

	if key := mine[0].verdict().Key; !reflect.DeepEqual(key, want.key) {
		t.Fatalf("verdict key %v, want %v", key, want.key)
	}
}

// checkCodeRow holds a code rule's row, and the key its audit entry lists, to the maps.
func checkCodeRow(t *testing.T, resource *compiledResource, random *rand.Rand, got *prepared, want plainRow) {
	t.Helper()

	var seen map[string]any

	code := &compiledCode{
		resource: "item", name: "probe", columns: someOf(random, resource.columnNames), facts: nil,
		implementation: func(row, _ map[string]any, _ RuleContext) (bool, error) {
			seen = row

			return true, nil
		},
	}
	current := &call{play: playAllow, code: nil}
	rowEnv := &env{
		evaluation: newEvaluation(nil, resource, modeNormal, current, false), row: got,
		context: RuleContext{Now: 0, Subject: nil},
	}

	if _, err := rowEnv.runCode(code); err != nil {
		t.Fatal(err)
	}

	if !reflect.DeepEqual(seen, plainPick(want.snapshot, code.columns)) {
		t.Fatalf("code rule row %#v, want %#v", seen, plainPick(want.snapshot, code.columns))
	}

	if keys := current.code[0].keys; len(keys) != 1 || !reflect.DeepEqual(keys[0], want.key) {
		t.Fatalf("code rule keys %v, want %v", keys, want.key)
	}
}

func TestUpdatedRowsMatchMaps(t *testing.T) {
	t.Parallel()

	resource := compactResource(t)
	random := rand.New(rand.NewPCG(20261221, 2)) //nolint:gosec // Seeded, so every run draws the same
	set := &compiledRuleSet{allow: nil, deny: nil}
	writes := &compiledWrites{
		tiers: nil, ops: nil, opNames: nil, target: nil, references: nil, create: set, update: set, remove: set,
		scopedBy: "", scoped: nil,
	}
	updates := &planner{resource: resource, writes: writes, required: nil, optional: nil}

	for range 2000 {
		checkUpdate(t, resource, random, updates)
	}
}

// compactPatch is a patch of some columns, each with a valid value, as checkPatch leaves it.
func compactPatch(random *rand.Rand, resource *compiledResource) map[string]any {
	patch := map[string]any{}

	for _, column := range someOf(random, resource.columnNames) {
		value, present := compactValue(random, resource.columns[column])
		if read, message := checkValue(resource.columns[column], value, present); message == "" {
			patch[column] = read.raw
		}
	}

	return patch
}

// checkUpdate holds a row an update leaves, what its rules read before and after, and the columns it changes, to the
// maps.
func checkUpdate(t *testing.T, resource *compiledResource, random *rand.Rand, updates *planner) {
	t.Helper()

	row := compactRow(random, resource, true)
	wantBefore := plainPrepare(resource, row, resource.columnNames)

	before, err := compactPrepare(resource, row, resource.columnNames)
	if err != nil {
		t.Fatal(err)
	}

	patch := compactPatch(random, resource)
	merging := plainPick(wantBefore.snapshot, resource.columnNames)
	maps.Copy(merging, patch)

	wantAfter := plainPrepare(resource, merging, resource.columnNames)
	after := merged(resource, before, patch)
	checkPrepared(t, resource, random, after, wantAfter)

	writeOp := &compiledOp{
		name: "edit", id: "item.edit", columns: nil, views: nil, groups: nil, keepsVisible: nil, mayLoseVisibility: "",
	}
	change := updates.update(writeOp, before, after).steps[0].pair.row

	for _, column := range resource.columnNames {
		if read := compactRead(resource, change, column, false); !reflect.DeepEqual(read, wantBefore.values[column]) {
			t.Fatalf("%s reads %#v before, want %#v", column, read, wantBefore.values[column])
		}

		if read := compactRead(resource, change, column, true); !reflect.DeepEqual(read, wantAfter.values[column]) {
			t.Fatalf("%s reads %#v after, want %#v", column, read, wantAfter.values[column])
		}
	}

	wantSet := map[string]any{}

	for column := range patch {
		if !sameValue(wantBefore.values[column], wantAfter.values[column]) {
			wantSet[column] = wantAfter.snapshot[column]
		}
	}

	if got := compactChanged(resource, before, after, patch); !reflect.DeepEqual(got, wantSet) {
		t.Fatalf("changed %#v, want %#v", got, wantSet)
	}

	if got := compactChanged(resource, before, after, nil); got != nil {
		t.Fatalf("changed %#v without a patch", got)
	}
}
