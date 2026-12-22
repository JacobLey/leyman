package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"reflect"
	"strconv"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The typed layer, on a policy with every column type (round trips) and on the vectors' writes policy (calls).

const typedPolicy = `{
	"lamassu": "0.3", "subject": "string", "facts": [],
	"resources": {
		"item": {
			"key": ["id"],
			"columns": {
				"id": "string", "label": "string?", "count": "integer", "limit": "integer?", "done": "boolean",
				"at": "timestamp", "until": "timestamp?", "stamp": "timestamp", "tags": "set<string>",
				"sizes": "set<integer>", "flags": "set<string>?"
			},
			"immutable": [], "facts": [], "code": [],
			"views": {
				"all": {"columns": ["id", "label", "count", "limit", "done", "at", "until", "stamp", "tags", "sizes",
					"flags"], "allow": [{"name": "anyone", "condition": {"const": true}}], "deny": [], "boundary": []},
				"short": {"columns": ["id", "count"], "allow": [{"name": "anyone", "condition": {"const": true}}],
					"deny": [], "boundary": []}
			}
		},
		"pair": {
			"key": ["name"], "columns": {"name": "string", "Name": "string"}, "immutable": [], "facts": [],
			"code": [], "views": {}
		}
	}
}`

type typedItem struct {
	ID    string
	Label *string
	Count int64
	Limit *int64
	Done  bool
	At    time.Time
	Until *time.Time
	Stamp int64
	Tags  []string
	Sizes []int64
	Flags *[]string
	note  string
	Extra string `lamassu:"-"`
}

type typedItemKey struct {
	ID string `lamassu:"id"`
}

type typedItemShort struct {
	ID    string
	Count int64
}

func typedLab(t *testing.T) (*lamassu.Policy, *lamassu.Table[typedItem, typedItemKey]) {
	t.Helper()

	policy, err := lamassu.ParsePolicy([]byte(typedPolicy), lamassu.CodeRules{})
	if err != nil {
		t.Fatal(err)
	}

	return policy, lamassu.MustBind[typedItem, typedItemKey](policy, "item")
}

func typedGate(t *testing.T, policy *lamassu.Policy) *lamassu.Gate {
	t.Helper()

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: lamassu.Sources{Facts: nil, Resources: nil},
		Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

func randomItem(random *rand.Rand, id int) typedItem {
	some := func() bool { return random.IntN(2) == 0 }
	moment := func() time.Time { return time.UnixMilli(random.Int64N(4_000_000_000_000)).UTC() }
	out := typedItem{
		ID: "i" + strconv.Itoa(id), Label: nil, Count: random.Int64N(1 << 53), Limit: nil, Done: some(), At: moment(),
		Until: nil, Stamp: random.Int64N(1 << 40), Tags: stringsIn(subsetOf(random, "a", "b", "c")),
		Sizes: []int64{}, Flags: nil, note: "", Extra: "",
	}

	if some() {
		label := string([]rune("a~é😀 ")[:random.IntN(4)])
		out.Label = &label
	}

	if some() {
		limit := -random.Int64N(1 << 53)
		out.Limit = &limit
	}

	if some() {
		until := moment()
		out.Until = &until
	}

	if some() {
		flags := stringsIn(subsetOf(random, "x", "y"))
		out.Flags = &flags
	}

	for range random.IntN(3) {
		out.Sizes = append(out.Sizes, random.Int64N(100))
	}

	return out
}

// Every column type survives a struct's trip through the gate: to a row, and back to a struct.
func TestTypedRoundTrip(t *testing.T) {
	t.Parallel()

	policy, table := typedLab(t)
	all := lamassu.MustProject[typedItem](table, "all")
	short := lamassu.MustProject[typedItemShort](table, "short")
	random := rand.New(rand.NewPCG(20261601, 4)) //nolint:gosec // Seeded, so every run draws the same

	for range 200 {
		rows := make([]typedItem, random.IntN(4))
		for index := range rows {
			rows[index] = randomItem(random, index)
		}

		got, err := all.Require(t.Context(), typedGate(t, policy), rows)
		if err != nil {
			t.Fatal(err)
		}

		if len(rows) > 0 && !reflect.DeepEqual(got, rows) {
			t.Fatalf("got %+v\nwant %+v", got, rows)
		}

		filtered, err := short.Filter(t.Context(), typedGate(t, policy), rows)
		if err != nil {
			t.Fatal(err)
		}

		for index, row := range filtered.Visible {
			if row != (typedItemShort{ID: rows[index].ID, Count: rows[index].Count}) {
				t.Errorf("got %+v of %+v", row, rows[index])
			}
		}
	}
}

// errOf is a call's error, for tables of calls.
func errOf(_ any, err error) error {
	return err
}

// TestTypedValuesTheGateReads encodes a nil slice of a nullable set, which is null, as pgx leaves a slice it scans NULL
// into, and a time too far away for its milliseconds, which the gate refuses.
func TestTypedValuesTheGateReads(t *testing.T) {
	t.Parallel()

	_, items := typedLab(t)

	var none []string

	stored := randomItem(rand.New(rand.NewPCG(1, 2)), 1) //nolint:gosec // Picks test cases, not secrets
	stored.Flags, stored.Tags, stored.At = &none, nil, time.Unix(1<<61, 0)

	row := items.Rows([]typedItem{stored})[0]
	if row["flags"] != nil || !reflect.DeepEqual(row["tags"], []any{}) || row["at"] != stored.At {
		t.Errorf("flags %v, tags %v, at %v", row["flags"], row["tags"], row["at"])
	}
}

func TestBindings(t *testing.T) {
	t.Parallel()

	policy, table := typedLab(t)

	type (
		missing  struct{ ID string }
		stranger struct {
			ID   string
			Name string
		}
		badTag struct {
			ID string `lamassu:"nope"`
		}
		twice struct {
			ID    string
			Other string `lamassu:"id"`
		}
		ambiguous   struct{ NAME string }
		wrongType   struct{ ID int64 }
		notNullable struct{ Label string }
		pointerless struct{ Tags *[]string }
		setOfInts   struct{ Tags []int64 }
	)

	for label, bind := range map[string]func() error{
		"a row that isn't a struct": func() error { return errOf(lamassu.Bind[string, typedItemKey](policy, "item")) },
		"an unknown resource":       func() error { return errOf(lamassu.Bind[typedItem, typedItemKey](policy, "nope")) },
		"a column with no field":    func() error { return errOf(lamassu.Bind[missing, typedItemKey](policy, "item")) },
		"a key that isn't a struct": func() error { return errOf(lamassu.Bind[typedItem, string](policy, "item")) },
		"a field of no column":      func() error { return errOf(lamassu.Project[stranger](table, "short")) },
		"a tag of no column":        func() error { return errOf(lamassu.Project[badTag](table, "short")) },
		"two fields of a column":    func() error { return errOf(lamassu.Project[twice](table, "short")) },
		"columns differing in case": func() error {
			return errOf(lamassu.Bind[ambiguous, struct{ Name string }](policy, "pair"))
		},
		"a field of the wrong type": func() error { return errOf(lamassu.Project[wrongType](table, "short")) },
		"a nullable column's value": func() error { return errOf(lamassu.Project[notNullable](table, "all")) },
		"a pointer to a set":        func() error { return errOf(lamassu.Project[pointerless](table, "all")) },
		"a set of the wrong type":   func() error { return errOf(lamassu.Project[setOfInts](table, "all")) },
		"an unknown view":           func() error { return errOf(lamassu.Project[typedItemShort](table, "nope")) },
		"no views, but fields":      func() error { return errOf(lamassu.Project[typedItemShort](table)) },
		"an op of no writes":        func() error { return errOf(lamassu.OpOf[editPatch](table, "edit")) },
	} {
		expectKind(t, label, bind(), lamassu.KindUsage)
	}
}

func TestOpBindings(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	documents := lamassu.MustBind[document, documentKey](lab.policy, "document")

	type notPatch struct{ Title string }

	for label, bind := range map[string]func() error{
		"an unknown op":           func() error { return errOf(lamassu.OpOf[editPatch](documents, "nope")) },
		"delete isn't an update":  func() error { return errOf(lamassu.OpOf[editPatch](documents, "delete")) },
		"a patch of plain fields": func() error { return errOf(lamassu.OpOf[notPatch](documents, "edit")) },
		"a column the op doesn't write": func() error {
			return errOf(lamassu.OpOf[struct{ Status lamassu.Field[string] }](documents, "edit"))
		},
	} {
		expectKind(t, label, bind(), lamassu.KindUsage)
	}

	policy, table := typedLab(t)

	for label, bind := range map[string]func(){
		"MustBind":    func() { lamassu.MustBind[struct{ ID string }, typedItemKey](policy, "item") },
		"MustProject": func() { lamassu.MustProject[typedItem](table, "short") },
		"MustOp":      func() { lamassu.MustOp[notPatch](documents, "edit") },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: want a panic", label)
				}
			}()

			bind()
		}()
	}
}

type document struct {
	ID          string
	FolderID    *string
	WorkspaceID string
	OrgID       string
	Title       string
	Body        string
	CreatedBy   string
	CreatedAt   int64
	ArchivedAt  *time.Time
	Status      string
}

type documentKey struct{ ID string }

type envelope struct {
	ID        string
	Title     string
	FolderID  *string
	CreatedBy string
}

type editPatch struct {
	Title      lamassu.Field[string]
	ArchivedAt lamassu.Field[*time.Time]
}

type share struct {
	DocumentID string
	Grantee    string
	Grants     []string
	ExpiresAt  *int64
	GrantedBy  string
}

type shareKey struct {
	DocumentID string
	Grantee    string
}

type regrantPatch struct {
	Grants lamassu.Field[[]string]
}

type writeTables struct {
	lab       *writeLab
	documents *lamassu.Table[document, documentKey]
	envelopes *lamassu.Projection[envelope, document, documentKey]
	nothing   *lamassu.Projection[struct{}, document, documentKey]
	edit      *lamassu.Op[editPatch, document, documentKey]
	shares    *lamassu.Table[share, shareKey]
	entries   *lamassu.Projection[share, share, shareKey]
	regrant   *lamassu.Op[regrantPatch, share, shareKey]
}

func newWriteTables(t *testing.T) *writeTables {
	t.Helper()

	lab := newWriteLab(t)
	documents := lamassu.MustBind[document, documentKey](lab.policy, "document")
	shares := lamassu.MustBind[share, shareKey](lab.policy, "share")

	return &writeTables{
		lab: lab, documents: documents, envelopes: lamassu.MustProject[envelope](documents, "envelope"),
		nothing: lamassu.MustProject[struct{}](documents), edit: lamassu.MustOp[editPatch](documents, "edit"),
		shares: shares, entries: lamassu.MustProject[share](shares, "entry"),
		regrant: lamassu.MustOp[regrantPatch](shares, "regrant"),
	}
}

func (w *writeTables) ada(t *testing.T) *lamassu.Gate {
	t.Helper()

	return w.lab.gate(t, lamassu.User{ID: "ada"}, w.lab.world)
}

func folder(id string) *string {
	return &id
}

// firstDocument is d1 as the writes world holds it.
func firstDocument() document {
	return document{
		ID: "d1", FolderID: folder("f1"), WorkspaceID: "w1", OrgID: "acme", Title: "Roadmap", Body: "Ship it",
		CreatedBy: "ada", CreatedAt: 1000, ArchivedAt: nil, Status: "draft",
	}
}

// echo is an applier that writes each row as it should: the new row, or the row as it was, changed by change.
func echo[Row any](change func(row *Row)) lamassu.TypedApplier[Row] {
	return func(_ context.Context, write lamassu.TypedWrite[Row]) ([]*Row, error) {
		out := make([]*Row, len(write.Rows))

		for index, row := range write.Rows {
			out[index] = row.Row
			if row.Row == nil {
				out[index] = row.Before
				change(out[index])
			}
		}

		return out, nil
	}
}

func unchanged[Row any](*Row) {}

func TestTypedCreate(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	gate := tables.ada(t)
	newRow := document{
		ID: "d9", FolderID: folder("f1"), WorkspaceID: "w1", OrgID: "acme", Title: "Notes", Body: "Draft",
		CreatedBy: "ada", CreatedAt: 1000, ArchivedAt: nil, Status: "draft",
	}

	created, err := tables.envelopes.Create(t.Context(), gate, newRow)
	if err != nil {
		t.Fatal(err)
	}

	written, err := created.Apply(t.Context(), gate, echo(unchanged[document]))

	want := []envelope{{ID: "d9", Title: "Notes", FolderID: folder("f1"), CreatedBy: "ada"}}
	if err != nil || written.Outcome != lamassu.AppliedOK || !reflect.DeepEqual(written.After, want) {
		t.Errorf("create: got %+v, %v", written, err)
	}
}

func TestTypedUpdate(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	archived := time.UnixMilli(2000).UTC()
	gate := tables.ada(t)

	edited, err := lamassu.Update(t.Context(), gate, tables.edit, tables.envelopes, documentKey{ID: "d1"},
		editPatch{Title: lamassu.To("Plan"), ArchivedAt: lamassu.To(&archived)})
	if err != nil {
		t.Fatal(err)
	}

	written, err := edited.Apply(t.Context(), gate, echo(func(row *document) {
		row.Title, row.ArchivedAt = "Plan", &archived
	}))
	if err != nil || written.After[0].Title != "Plan" {
		t.Errorf("edit: got %+v, %v", written, err)
	}

	// A patch leaves the fields not Set as they are: a title of "" here would change it
	gate = tables.ada(t)

	archiving, err := lamassu.Update(t.Context(), gate, tables.edit, tables.nothing, documentKey{ID: "d1"},
		editPatch{Title: lamassu.Field[string]{}, ArchivedAt: lamassu.To(&archived)})
	if err != nil {
		t.Fatal(err)
	}

	applied, err := archiving.Apply(t.Context(), gate, echo(func(row *document) { row.ArchivedAt = &archived }))
	if err != nil || applied.Outcome != lamassu.AppliedOK {
		t.Errorf("archive: got %+v, %v", applied, err)
	}
}

func TestTypedDelete(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	gate := tables.ada(t)

	deleted, err := tables.documents.Delete(t.Context(), gate, documentKey{ID: "d1"})
	if err != nil {
		t.Fatal(err)
	}

	written, err := deleted.Apply(t.Context(), gate, echo(unchanged[document]))
	if err != nil || written.Outcome != lamassu.AppliedOK || len(written.After) != 1 {
		t.Errorf("delete: got %+v, %v", written, err)
	}
}

func TestTypedUpsert(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	gate := tables.ada(t)

	upserted, err := lamassu.Upsert(t.Context(), gate, tables.entries,
		share{DocumentID: "d1", Grantee: "bob", Grants: []string{}, ExpiresAt: nil, GrantedBy: "ada"},
		tables.regrant, regrantPatch{Grants: lamassu.To([]string{"envelope"})})
	if err != nil || upserted.Outcome != lamassu.WriteApproved || upserted.Approval.Kind != "update" {
		t.Fatalf("upsert: got %s, %v", mustMarshal(upserted), err)
	}

	conflict, err := upserted.Apply(t.Context(), gate, func(context.Context, lamassu.TypedWrite[share]) (
		[]*share, error,
	) {
		return []*share{nil}, nil
	})
	if err != nil || conflict.Outcome != lamassu.AppliedConflict || conflict.After != nil {
		t.Errorf("conflict: got %+v, %v", conflict, err)
	}
}

func TestTypedApplyContract(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	gate := tables.lab.gate(t, lamassu.User{ID: "cy"}, tables.lab.world)

	denied, err := tables.documents.Delete(t.Context(), gate, documentKey{ID: "d1"})
	if err != nil || denied.Outcome == lamassu.WriteApproved {
		t.Fatalf("got %s, %v", mustMarshal(denied), err)
	}

	_, err = denied.Apply(t.Context(), gate, echo(unchanged[document]))
	expectMessage(t, "an authorization not approved", err, lamassu.KindUsage, "needs an approval")

	_, err = denied.Apply(t.Context(), gate, nil)
	expectMessage(t, "no applier", err, lamassu.KindUsage, "needs an applier")

	gate = tables.ada(t)

	approved, err := tables.documents.Delete(t.Context(), gate, documentKey{ID: "d1"})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := approved.Apply(t.Context(), gate, func(context.Context, lamassu.TypedWrite[document]) (
		[]*document, error,
	) {
		return nil, errApp
	}); !errors.Is(err, errApp) {
		t.Errorf("a failing applier: want its error, got %v", err)
	}
}

// typedCalls are one of each typed call, on rows the gate never decides: each is refused first.
func typedCalls(ctx context.Context, tables *writeTables) map[string]func(gate *lamassu.Gate) error {
	key, row := documentKey{ID: "d1"}, firstDocument()
	patch := editPatch{Title: lamassu.To("Plan"), ArchivedAt: lamassu.Field[*time.Time]{}}
	fetch := func(context.Context, lamassu.CandidateRequest) (lamassu.Candidates, error) {
		return tables.documents.Candidates(nil), errApp
	}
	shareRow := share{DocumentID: "d1", Grantee: "bob", Grants: nil, ExpiresAt: nil, GrantedBy: "ada"}

	return map[string]func(gate *lamassu.Gate) error{
		"Read":    func(gate *lamassu.Gate) error { return errOf(tables.envelopes.Read(ctx, gate, key)) },
		"Filter":  func(gate *lamassu.Gate) error { return errOf(tables.envelopes.Filter(ctx, gate, nil)) },
		"Require": func(gate *lamassu.Gate) error { return errOf(tables.envelopes.Require(ctx, gate, nil)) },
		"FromKeys": func(gate *lamassu.Gate) error {
			return errOf(tables.envelopes.FromKeys(ctx, gate, nil, lamassu.KeysFilter))
		},
		"Page": func(gate *lamassu.Gate) error {
			return errOf(tables.envelopes.Page(ctx, gate, lamassu.Paging{
				Fetch: fetch, Cursor: lamassu.UnsafePlainCursors(), Limit: 1, After: nil, BatchSize: 0, MaxFetches: 1,
				Order: nil,
			}))
		},
		"CountVisible": func(gate *lamassu.Gate) error {
			return errOf(tables.envelopes.CountVisible(ctx, gate, lamassu.Counting{
				Fetch: fetch, Cursor: lamassu.UnsafePlainCursors(), After: nil, BatchSize: 1, MaxFetches: 1,
			}))
		},
		"Create": func(gate *lamassu.Gate) error { return errOf(tables.envelopes.Create(ctx, gate, row)) },
		"Update": func(gate *lamassu.Gate) error {
			return errOf(lamassu.Update(ctx, gate, tables.edit, tables.envelopes, key, patch))
		},
		"Delete": func(gate *lamassu.Gate) error { return errOf(tables.documents.Delete(ctx, gate, key)) },
		"Upsert": func(gate *lamassu.Gate) error {
			return errOf(lamassu.Upsert(ctx, gate, tables.entries, shareRow, tables.regrant,
				regrantPatch{Grants: lamassu.To([]string{})}))
		},
	}
}

// Every typed call fails, before doing anything, on a gate of another policy or a spent gate.
func TestTypedCallsCheckTheirGate(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)

	other, err := lamassu.ParsePolicy(mustMarshal(tables.lab.document), lamassu.CodeRules{})
	if err != nil {
		t.Fatal(err)
	}

	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}

	foreign, err := lamassu.NewGate(t.Context(), other, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: run.sources(tables.lab.document, tables.lab.world),
		Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	spent := tables.ada(t)
	if _, err := lamassu.UnsafeRawWrite(t.Context(), spent, "document", "spend it", func(context.Context) (int, error) {
		return 0, nil
	}); err != nil {
		t.Fatal(err)
	}

	for name, call := range typedCalls(t.Context(), tables) {
		expectMessage(t, name+" on another policy's gate", call(foreign), lamassu.KindUsage, "another policy")
		expectMessage(t, name+" on a spent gate", call(spent), lamassu.KindUsage, "spent")
	}
}

func TestTypedTablesMatch(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	ctx, key := t.Context(), documentKey{ID: "d1"}
	patch := editPatch{Title: lamassu.To("Plan"), ArchivedAt: lamassu.Field[*time.Time]{}}
	shareRow := share{DocumentID: "d1", Grantee: "bob", Grants: nil, ExpiresAt: nil, GrantedBy: "ada"}
	otherShares := lamassu.MustProject[share](lamassu.MustBind[share, shareKey](tables.lab.policy, "share"), "entry")
	otherDocuments := lamassu.MustProject[struct{}](lamassu.MustBind[document, documentKey](tables.lab.policy,
		"document"))

	_, err := lamassu.Upsert(ctx, tables.ada(t), otherShares, shareRow, tables.regrant,
		regrantPatch{Grants: lamassu.To([]string{})})
	expectMessage(t, "an upsert across tables", err, lamassu.KindUsage, "different tables")

	_, err = lamassu.Update(ctx, tables.ada(t), tables.edit, otherDocuments, key, patch)
	expectMessage(t, "an update across tables", err, lamassu.KindUsage, "different tables")
}

func TestTypedReads(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	gate := tables.ada(t)
	ctx := t.Context()

	read, err := tables.envelopes.Read(ctx, gate, documentKey{ID: "d1"})
	if err != nil || !read.Found || read.Value.Title != "Roadmap" {
		t.Errorf("read: got %+v, %v", read, err)
	}

	hidden, err := tables.envelopes.Read(ctx, gate, documentKey{ID: "d2"})
	if err != nil || hidden.Found {
		t.Errorf("read of a hidden row: got %+v, %v", hidden, err)
	}

	keys := []documentKey{{ID: "d1"}, {ID: "d2"}, {ID: "d4"}}

	fromKeys, err := tables.envelopes.FromKeys(ctx, gate, keys, lamassu.KeysFilter)
	if err != nil || len(fromKeys.Visible) != 2 || fromKeys.DeniedCount != 1 {
		t.Errorf("fromKeys: got %+v, %v", fromKeys, err)
	}

	sameJSON(t, "an authorization marshals as its outcome", lamassu.Authorization[envelope, document]{
		Authorized: lamassu.Authorized{
			Outcome: lamassu.WriteNotFound, Approval: nil, Verdicts: nil, Column: "", Message: "",
		},
	}, json.RawMessage(`{"outcome":"not-found"}`))
}

func TestTypedPages(t *testing.T) {
	t.Parallel()

	tables := newWriteTables(t)
	gate := tables.ada(t)
	ctx := t.Context()
	keys := []documentKey{{ID: "d1"}, {ID: "d2"}, {ID: "d4"}}
	byKeys := func(context.Context, lamassu.CandidateRequest) (lamassu.Candidates, error) {
		return tables.documents.KeyCandidates(keys), nil
	}

	page, err := tables.envelopes.Page(ctx, gate, lamassu.Paging{
		Fetch: byKeys, Cursor: lamassu.UnsafePlainCursors(), Limit: 5, After: nil, BatchSize: 5, MaxFetches: 1,
		Order: nil,
	})
	if err != nil || len(page.Visible) != 2 || page.Visible[0].ID != "d1" {
		t.Errorf("page: got %+v, %v", page, err)
	}

	rows, err := tables.envelopes.Page(ctx, gate, lamassu.Paging{
		Fetch: func(context.Context, lamassu.CandidateRequest) (lamassu.Candidates, error) {
			return tables.documents.Candidates([]document{firstDocument()}), nil
		},
		Cursor: lamassu.UnsafePlainCursors(), Limit: 5, After: nil, BatchSize: 5, MaxFetches: 1, Order: nil,
	})
	if err != nil || !reflect.DeepEqual(rows.Visible, page.Visible[:1]) {
		t.Errorf("page of rows: got %+v, %v", rows, err)
	}

	checkTypedOrder(t, tables, gate)

	counted, err := tables.envelopes.CountVisible(ctx, gate, lamassu.Counting{
		Fetch: byKeys, Cursor: lamassu.UnsafePlainCursors(), After: nil, BatchSize: 5, MaxFetches: 1,
	})
	if err != nil || counted.Count != 2 {
		t.Errorf("count: got %s, %v", mustMarshal(counted), err)
	}
}

// checkTypedOrder pages a projection in an order: the fetcher is asked in it, and a column the projection's views
// don't show is refused when the page is asked for.
func checkTypedOrder(t *testing.T, tables *writeTables, gate *lamassu.Gate) {
	t.Helper()

	var asked []lamassu.PageOrder

	newest := []lamassu.PageOrder{{Column: "createdAt", Direction: lamassu.Desc, Nulls: ""}}
	paging := lamassu.Paging{
		Fetch: func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
			asked = request.Order

			return tables.documents.Candidates([]document{firstDocument()}), nil
		},
		Cursor: lamassu.UnsafePlainCursors(), Limit: 5, After: nil, BatchSize: 5, MaxFetches: 1, Order: newest,
	}

	if _, err := tables.envelopes.Page(t.Context(), gate, paging); err != nil || !reflect.DeepEqual(asked, newest) {
		t.Errorf("ordered page: asked in %v, %v", asked, err)
	}

	paging.Order = []lamassu.PageOrder{{Column: "body", Direction: lamassu.Asc, Nulls: ""}}
	_, err := tables.envelopes.Page(t.Context(), gate, paging)
	expectKind(t, "an order by a column the projection doesn't show", err, lamassu.KindUsage)
}
