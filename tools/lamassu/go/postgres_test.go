package lamassu_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	mathrand "math/rand/v2"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The translator against the devcontainer's Postgres (Dagger binds it under the same name), on a schema of each test's
// own: for random policies, worlds and principals of the scope lab, the rows its SQL selects (as a filter, page by
// page, and counted) hold every row the gate allows, and only those when the scope is exact (SPEC.md section 13).

// labTables are the scope lab's tables, under names unlike the policy's, so the bindings are what connects them: a
// table whose name needs quoting, and columns renamed. Each time is stored twice, as epoch milliseconds and as a
// `timestamptz` within the same millisecond, for bindings to choose between. Then folders and documents, each keyed by
// workspace and id.
const labTables = `
CREATE TABLE "Item" (
	item_id bigint PRIMARY KEY, kind text, tags text[], lvl bigint, flag boolean, owner_id bigint, parent_id bigint,
	seen_ms bigint, seen_tz timestamptz, due_ms bigint, due_tz timestamptz
);
CREATE TABLE label (item_id bigint NOT NULL, label text NOT NULL);
CREATE TABLE access_grant (
	item_id bigint NOT NULL, subject_id bigint NOT NULL, until bigint, lvl bigint, until_tz timestamptz
);
CREATE TABLE pinned (item_id bigint NOT NULL);
CREATE TABLE starred (item_id bigint NOT NULL, subject_id bigint NOT NULL);
CREATE TABLE by_owner (owner_id bigint NOT NULL);
CREATE TABLE note (owner_id bigint NOT NULL, subject_id bigint NOT NULL, note text NOT NULL);
CREATE TABLE member (item_id bigint NOT NULL, member bigint NOT NULL);
CREATE TABLE folder (ws bigint, id bigint, open boolean, PRIMARY KEY (ws, id));
CREATE TABLE doc (ws bigint, id bigint, folder_ws bigint, folder_id bigint, PRIMARY KEY (ws, id));
CREATE TABLE doc_tag (ws bigint NOT NULL, id bigint NOT NULL, tag text NOT NULL);
`

// labDB is a connection with a schema of the test's own holding the lab's tables, dropped once the test ends. Each
// check runs in a transaction it rolls back, so the tables start empty.
type labDB struct {
	t      *testing.T
	conn   *pgx.Conn
	schema string
}

func newLabDB(t *testing.T) labDB {
	t.Helper()

	conn, err := pgx.Connect(t.Context(), os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}

	var suffix [8]byte

	_, _ = rand.Read(suffix[:])
	schema := "lamassu_test_" + hex.EncodeToString(suffix[:])
	quoted := pgx.Identifier{schema}.Sanitize()

	t.Cleanup(func() {
		_, _ = conn.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE")
		_ = conn.Close(context.Background())
	})

	setup := "CREATE SCHEMA " + quoted + "; SET search_path TO " + quoted + ";" + labTables + "RESET search_path;"
	if _, err := conn.Exec(t.Context(), setup); err != nil {
		t.Fatal(err)
	}

	return labDB{t: t, conn: conn, schema: schema}
}

func (database labDB) table(name string) string {
	return pgx.Identifier{database.schema, name}.Sanitize()
}

// inTransaction inserts rows, then checks what the database holds, and rolls back.
func (database labDB) inTransaction(ctx context.Context, inserts []insert, check func(ctx context.Context, transaction pgx.Tx)) {
	database.t.Helper()

	transaction, err := database.conn.Begin(ctx)
	if err != nil {
		database.t.Fatal(err)
	}

	defer func() { _ = transaction.Rollback(context.WithoutCancel(ctx)) }()

	batch := &pgx.Batch{QueuedQueries: nil}

	for _, row := range inserts {
		placeholders := make([]string, len(row.values))
		for index := range row.values {
			placeholders[index] = "$" + strconv.Itoa(index+1)
		}

		batch.Queue("INSERT INTO "+database.table(row.table)+" VALUES ("+strings.Join(placeholders, ", ")+")", row.values...)
	}

	if err := transaction.SendBatch(ctx, batch).Close(); err != nil {
		database.t.Fatal(err)
	}

	check(ctx, transaction)
}

func (database labDB) query(ctx context.Context, transaction pgx.Tx, text string, values []any) []map[string]any {
	database.t.Helper()

	found, err := transaction.Query(ctx, text, values...)
	if err != nil {
		database.t.Fatalf("%v\n%s", err, text)
	}

	rows, err := pgx.CollectRows(found, pgx.RowToMap)
	if err != nil {
		database.t.Fatal(err)
	}

	return rows
}

// pages are the rows of every page of a scope, in order, each page checked by check.
func (database labDB) pages(ctx context.Context, transaction pgx.Tx, translator *lamassu.PostgresTranslator,
	scope lamassu.Scope, options lamassu.PageQueryOptions, check func(page []map[string]any),
) []map[string]any {
	database.t.Helper()

	paged := []map[string]any{}

	for {
		query, err := translator.Page(scope, options)
		if err != nil {
			database.t.Fatal(err)
		}

		rows := database.query(ctx, transaction, query.Text, query.Values)
		check(rows)
		paged = append(paged, rows...)

		if len(rows) < options.Limit {
			return paged
		}

		options.After = rows[len(rows)-1]
	}
}

// insert is a row to insert into a table.
type insert struct {
	table  string
	values []any
}

// labTimeColumns are which of the lab's times the bindings read from their `timestamptz` column, the rest from their
// milliseconds.
type labTimeColumns struct {
	seenAt, dueAt, until bool
}

func labBindings(schema string) lamassu.PostgresBindings {
	return labBindingsWith(schema, labTimeColumns{seenAt: false, dueAt: false, until: false})
}

func labBindingsWith(schema string, times labTimeColumns) lamassu.PostgresBindings {
	relation := func(table string, key map[string]string) lamassu.PostgresRelation {
		return lamassu.PostgresRelation{
			Schema: schema, Table: table, Key: key, Subject: "", Element: "", Fields: nil, Timestamptz: nil,
		}
	}
	columns := map[string]string{
		"id": "item_id", "level": "lvl", "ownerId": "owner_id", "parentId": "parent_id", "seenAt": "seen_ms",
		"dueAt": "due_ms",
	}
	timestamptz := []string{}

	if times.seenAt {
		columns["seenAt"], timestamptz = "seen_tz", append(timestamptz, "seenAt")
	}

	if times.dueAt {
		columns["dueAt"], timestamptz = "due_tz", append(timestamptz, "dueAt")
	}

	byID := map[string]string{"id": "item_id"}
	grant := relation("access_grant", byID)
	grant.Subject, grant.Fields = "subject_id", map[string]string{"level": "lvl"}

	if times.until {
		grant.Fields["until"], grant.Timestamptz = "until_tz", []string{"until"}
	}

	labels := relation("label", byID)
	labels.Element = "label"
	notes := relation("note", map[string]string{"ownerId": "owner_id"})
	notes.Subject, notes.Element = "subject_id", "note"
	starred := relation("starred", byID)
	starred.Subject = "subject_id"
	members := relation("member", byID)
	members.Element = "member"

	return lamassu.PostgresBindings{"item": {
		Schema: schema, Table: "Item", Columns: columns, Timestamptz: timestamptz,
		Facts: map[string]lamassu.PostgresRelation{
			"labels": labels, "grant": grant, "notes": notes, "members": members,
			"pinned":  relation("pinned", byID),
			"starred": starred,
			"byOwner": relation("by_owner", map[string]string{"ownerId": "owner_id"}),
		},
	}}
}

// stranger is a subject no principal of the lab has: a relation row for it must never match.
const stranger = 999

// relationRows are, by fact, its relation's table and the rows of one entry of the fact's value: for each subject
// where the relation is matched on it, and other rows for a stranger. asTimestamptz writes a time as the `timestamptz`
// a relation stores beside its milliseconds.
func relationRows(subjects []any, asTimestamptz func(milliseconds any) any) map[string]func(entry worldFact) (string, [][]any) {
	elements := func(table, column string) func(entry worldFact) (string, [][]any) {
		return func(entry worldFact) (string, [][]any) {
			elements := anySlice(entry.Value)
			out := make([][]any, len(elements))

			for index, element := range elements {
				out[index] = []any{entry.Key[column], element}
			}

			return table, out
		}
	}
	flag := func(table, column string) func(entry worldFact) (string, [][]any) {
		return func(entry worldFact) (string, [][]any) {
			if entry.Value != true {
				return table, nil
			}

			return table, [][]any{{entry.Key[column]}}
		}
	}

	return map[string]func(entry worldFact) (string, [][]any){
		"labels": elements("label", "id"), "members": elements("member", "id"),
		"pinned": flag("pinned", "id"), "byOwner": flag("by_owner", "ownerId"),
		"grant": func(entry worldFact) (string, [][]any) {
			out := [][]any{{entry.Key["id"], stranger, 4, 2, asTimestamptz(int64(4))}}

			if grant, ok := entry.Value.(map[string]any); ok {
				for _, subject := range subjects {
					out = append(out, []any{
						entry.Key["id"], subject, grant["until"], grant["level"], asTimestamptz(grant["until"]),
					})
				}
			}

			return "access_grant", out
		},
		"starred": func(entry worldFact) (string, [][]any) { return "starred", starredRows(entry, subjects) },
		"notes": func(entry worldFact) (string, [][]any) {
			out := make([][]any, 1, 1+len(subjects)*len(anySlice(entry.Value)))
			out[0] = []any{entry.Key["ownerId"], stranger, "a"}

			for _, note := range anySlice(entry.Value) {
				for _, subject := range subjects {
					out = append(out, []any{entry.Key["ownerId"], subject, note})
				}
			}

			return "note", out
		},
	}
}

// starredRows are a stranger's star of an entry's item, and each subject's when the entry says it is starred.
func starredRows(entry worldFact, subjects []any) [][]any {
	out := [][]any{{entry.Key["id"], stranger}}

	if entry.Value == true {
		for _, subject := range subjects {
			out = append(out, []any{entry.Key["id"], subject})
		}
	}

	return out
}

func anySlice(value any) []any {
	out := []any{}

	switch list := value.(type) {
	case []string:
		for _, item := range list {
			out = append(out, item)
		}
	case []int64:
		for _, item := range list {
			out = append(out, item)
		}
	}

	return out
}

// timestamptz is a time `micros` microseconds past its millisecond, so the gate's floor of it is the time, or nil.
func timestamptz(milliseconds any, micros int) any {
	at, ok := milliseconds.(int64)
	if !ok {
		return nil
	}

	return time.UnixMilli(at).Add(time.Duration(micros) * time.Microsecond)
}

// worldInserts are a world's rows, and each row fact's value as the rows of its relation. Each time is written as its
// milliseconds and as a `timestamptz` some microseconds past them, taken in turn from micros.
func worldInserts(data world, rows []map[string]any, subject any, micros []int) []insert {
	out := []insert{}
	turn := 0
	asTimestamptz := func(milliseconds any) any {
		turn++

		return timestamptz(milliseconds, micros[turn%len(micros)])
	}

	for _, row := range rows {
		out = append(out, insert{table: "Item", values: []any{
			row["id"], row["kind"], row["tags"], row["level"], row["flag"], row["ownerId"], row["parentId"],
			row["seenAt"], asTimestamptz(row["seenAt"]), row["dueAt"], asTimestamptz(row["dueAt"]),
		}})
	}

	subjects := []any{}
	if subject != nil {
		subjects = append(subjects, subject)
	}

	relations := relationRows(subjects, asTimestamptz)

	for _, fact := range []string{"labels", "members", "pinned", "byOwner", "grant", "notes"} {
		for _, entry := range data.Resources["item"].Facts[fact] {
			table, values := relations[fact](entry)
			for _, row := range values {
				out = append(out, insert{table: table, values: row})
			}
		}
	}

	return out
}

func idsOf(rows []map[string]any) []int64 {
	out := make([]int64, len(rows))
	for index, row := range rows {
		out[index], _ = row["id"].(int64)
	}

	return out
}

// labRun is one run of the property: a random request, the world's rows and what the gate allows of them, with which
// times are bound as `timestamptz`, and the order its pages are in.
type labRun struct {
	gate    *lamassu.Gate
	scope   lamassu.Scope
	views   []string
	rows    []map[string]any
	allowed []int64
	limit   int
	shape   lamassu.PostgresShape
	times   labTimeColumns
	inserts []insert
	order   []lamassu.PageOrder
}

// labMicros are 1 to 12 offsets of 0 to 999 microseconds, for a world's times in turn.
func labMicros(random *mathrand.Rand) []int {
	micros := make([]int, 1+random.IntN(12))
	for index := range micros {
		micros[index] = random.IntN(1000)
	}

	return micros
}

func randomTimeColumns(random *mathrand.Rand) labTimeColumns {
	return labTimeColumns{seenAt: random.IntN(2) == 0, dueAt: random.IntN(2) == 0, until: random.IntN(2) == 0}
}

// newLabRun draws a run, or nil when the gate refuses the principal: a deny rule reads a fact the world leaves out.
func newLabRun(ctx context.Context, t *testing.T, random *mathrand.Rand) (*lamassu.Policy, *labRun) {
	t.Helper()

	policy, document := randomLabPolicy(t, random)
	times := labWorldTimes(random)
	data, rows := labWorld(random, times)
	principal, subject := labPrincipal(random)
	views := [][]string{{"base"}, {"full"}, {"full", "base"}}[random.IntN(3)]
	run := &labRun{
		//nolint:exhaustruct_v5 // Set once the gate derives it
		gate: nil, scope: lamassu.Scope{}, views: views, rows: rows, allowed: nil, limit: 1 + random.IntN(3),
		shape: []lamassu.PostgresShape{lamassu.PostgresShapeIn, lamassu.PostgresShapeAny}[random.IntN(2)],
		times: randomTimeColumns(random), inserts: worldInserts(data, rows, subject, labMicros(random)),
		order: labOrder(random, views),
	}
	harness := &harness{log: nil, audit: nil}

	gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
		Principal: principal, Now: time.UnixMilli(times[random.IntN(len(times))]), Sources: harness.sources(document, data),
		Audit: harness.sink,
	})
	if errors.Is(err, lamassu.ErrUsage) {
		return policy, nil
	}

	if err != nil {
		t.Fatal(err)
	}

	run.gate = gate

	if run.scope, err = gate.Scope(ctx, "item", run.views); err != nil {
		t.Fatal(err)
	}

	filtered, err := gate.Filter(ctx, "item", rows, lamassu.Views{Required: run.views, Optional: nil})
	if err != nil {
		t.Fatal(err)
	}

	run.allowed = idsOf(filtered.Visible)

	return policy, run
}

func TestPostgresTranslator(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	database := newLabDB(t)
	random := mathrand.New(mathrand.NewPCG(20261312, 4)) //nolint:gosec // Seeded, so every run draws the same
	runs, exact, skipped := 0, 0, 0

	for range 600 {
		policy, run := newLabRun(ctx, t, random)
		if run == nil {
			skipped++

			continue
		}

		translator, err := lamassu.NewPostgresTranslator(policy, labBindingsWith(database.schema, run.times))
		if err != nil {
			t.Fatal(err)
		}

		database.inTransaction(ctx, run.inserts, func(ctx context.Context, transaction pgx.Tx) {
			checkLabRun(ctx, database, transaction, translator, run)
		})

		runs++

		if run.scope.Exact {
			exact++
		}
	}

	t.Logf("%d runs, %d with an exact scope, %d skipped for a deny rule's missing fact", runs, exact, skipped)

	if exact <= runs/4 {
		t.Errorf("only %d of %d runs had an exact scope", exact, runs)
	}
}

// checkLabRun checks the rows the translated where, count and pages select hold every row the gate allows, and only
// those when the scope is exact.
func checkLabRun(ctx context.Context, database labDB, transaction pgx.Tx, translator *lamassu.PostgresTranslator, run *labRun) {
	database.t.Helper()

	where, err := translator.Where(run.scope, lamassu.WhereOptions{Alias: "", FirstParameter: 0, Shape: run.shape})
	if err != nil {
		database.t.Fatal(err)
	}

	inScope := idsOf(database.query(ctx, transaction, "SELECT t.item_id AS id FROM "+database.table("Item")+" t WHERE "+
		where.Text+" ORDER BY t.item_id", where.Values))
	if slices.ContainsFunc(run.allowed, func(id int64) bool { return !slices.Contains(inScope, id) }) ||
		(run.scope.Exact && !slices.Equal(inScope, run.allowed)) {
		database.t.Fatalf("the scope %s selects %v, and the gate allows %v\n%s", mustMarshal(run.scope), inScope,
			run.allowed, where.Text)
	}

	count, err := translator.Count(run.scope)
	if err != nil {
		database.t.Fatal(err)
	}

	if counted := database.query(ctx, transaction, count.Text, count.Values); counted[0]["count"] != int64(len(inScope)) {
		database.t.Fatalf("the count %v of %v\n%s", counted, inScope, count.Text)
	}

	// Pages read every row in scope once, in order, each one the gate can check
	inOrder := slices.SortedFunc(slices.Values(slices.DeleteFunc(slices.Clone(run.rows), func(row map[string]any) bool {
		id, _ := row["id"].(int64)

		return !slices.Contains(inScope, id)
	})), compareInOrder(run.order, []string{"id"}))
	options := lamassu.PageQueryOptions{Limit: run.limit, After: nil, Order: run.order}

	paged := idsOf(database.pages(ctx, transaction, translator, run.scope, options, func(page []map[string]any) {
		checkPage(ctx, database.t, run, page)
	}))
	if want := idsOf(inOrder); !slices.Equal(paged, want) {
		database.t.Fatalf("pages in %s of %s select %v, not %v", mustMarshal(run.order), mustMarshal(run.scope), paged,
			want)
	}

	// The gate pages the rows it allows once, in order, over the translator's pages
	visible := slices.DeleteFunc(idsOf(inOrder), func(id int64) bool { return !slices.Contains(run.allowed, id) })
	if walked := walkGate(ctx, database, transaction, translator, run); !slices.Equal(walked, visible) {
		database.t.Fatalf("the gate pages %v in %s, not %v", walked, mustMarshal(run.order), visible)
	}
}

// walkGate is the ids of the rows the gate's pages hold, page by page to the end, over a fetcher running the
// translator's pages.
func walkGate(ctx context.Context, database labDB, transaction pgx.Tx, translator *lamassu.PostgresTranslator,
	run *labRun,
) []int64 {
	database.t.Helper()

	fetch := func(ctx context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		query, err := translator.Page(request.Scope, lamassu.PageQueryOptions{
			Limit: request.Limit, After: request.After, Order: request.Order,
		})
		if err != nil {
			return lamassu.Candidates{}, fmt.Errorf("the translator's page: %w", err)
		}

		return lamassu.RowCandidates(database.query(ctx, transaction, query.Text, query.Values)), nil
	}
	walked := []int64{}

	var cursor any

	for {
		page, err := run.gate.Page(ctx, "item", lamassu.PageOptions{
			Views: lamassu.Views{Required: run.views, Optional: nil}, Fetch: fetch, Cursor: lamassu.UnsafePlainCursors(),
			Limit: run.limit, After: cursor, Order: run.order, BatchSize: 0, MaxFetches: 2,
		})
		if err != nil {
			database.t.Fatal(err)
		}

		walked = append(walked, idsOf(page.Visible)...)

		if cursor = page.NextCursor; cursor == nil {
			return walked
		}
	}
}

// checkPage checks the gate can check each row of a page, allowing the ones it allowed of the world.
func checkPage(ctx context.Context, t *testing.T, run *labRun, page []map[string]any) {
	t.Helper()

	checked, err := run.gate.Filter(ctx, "item", page, lamassu.Views{Required: run.views, Optional: nil})
	if err != nil {
		t.Fatal(err)
	}

	want := slices.DeleteFunc(idsOf(page), func(id int64) bool { return !slices.Contains(run.allowed, id) })
	if got := idsOf(checked.Visible); !slices.Equal(got, want) {
		t.Fatalf("the gate allows %v of a page, not %v", got, want)
	}
}

// unionPolicy allows items flagged, or owned by the subject: a scope of two branches.
func unionPolicy(t *testing.T) *lamassu.Policy {
	t.Helper()

	rule := func(name, column string, value map[string]any) map[string]any {
		return map[string]any{"name": name, "condition": map[string]any{"eq": []any{
			map[string]any{"column": column}, value,
		}}}
	}
	document := labDocument(map[string]any{
		"columns": []string{"id"}, "deny": []any{}, "boundary": []any{}, "allow": []any{
			rule("flagged", "flag", map[string]any{"literal": true}),
			rule("owned", "ownerId", map[string]any{"context": "subject"}),
		},
	}, map[string]any{"columns": []string{"id"}, "allow": []any{}, "deny": []any{}, "boundary": []any{}})

	policy, err := lamassu.ParsePolicy(mustMarshal(document), labRuleCode())
	if err != nil {
		t.Fatal(err)
	}

	return policy
}

func TestPostgresUnionPages(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	database := newLabDB(t)
	policy := unionPolicy(t)

	gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: 1}, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{Facts: nil, Resources: nil},
	})
	if err != nil {
		t.Fatal(err)
	}

	scope, err := gate.Scope(ctx, "item", []string{"base"})
	if err != nil || len(scope.Branches) != 2 {
		t.Fatalf("a scope of two branches: %v, %v", scope, err)
	}

	translator, err := lamassu.NewPostgresTranslator(policy, labBindings(database.schema))
	if err != nil {
		t.Fatal(err)
	}

	// Items 1 to 5 are flagged and 5 to 7 owned, so ascending the flagged rule fills two pages before the owned one's
	// first match, and descending the owned rule fills one; item 8 is neither
	inserts := make([]insert, 0, 8)

	for id := range int64(8) {
		inserts = append(inserts, insert{table: "Item", values: []any{
			id + 1, nil, nil, nil, id < 5, map[bool]int{true: 1, false: 2}[id >= 4 && id < 7], nil, nil, nil, nil, nil,
		}})
	}

	database.inTransaction(ctx, inserts, func(ctx context.Context, transaction pgx.Tx) {
		for want, order := range map[string][]lamassu.PageOrder{
			"[[1,2],[3,4],[5,6],[7]]": nil,
			"[[7,6],[5,4],[3,2],[1]]": {{Column: "id", Direction: lamassu.Desc, Nulls: ""}},
		} {
			pages := [][]int64{}
			options := lamassu.PageQueryOptions{Limit: 2, After: nil, Order: order}
			database.pages(ctx, transaction, translator, scope, options, func(page []map[string]any) {
				pages = append(pages, idsOf(page))
			})

			if got := string(mustMarshal(pages)); got != want {
				t.Errorf("pages in %s: want %s, got %s", mustMarshal(order), want, got)
			}
		}
	})
}

// compositePolicy keys folders and documents by workspace and id: a document is readable when tagged public or in an
// open folder, unless tagged secret.
const compositePolicy = `{
	"lamassu": "0.3", "subject": "integer", "facts": [],
	"resources": {
		"folder": {
			"key": ["ws", "id"], "columns": {"ws": "integer", "id": "integer", "open": "boolean?"},
			"immutable": [], "facts": [], "code": [],
			"views": {"read": {
				"columns": ["ws", "id"], "deny": [], "boundary": [],
				"allow": [{"name": "open", "condition": {"eq": [{"column": "open"}, {"literal": true}]}}]
			}}
		},
		"doc": {
			"key": ["ws", "id"],
			"columns": {"ws": "integer", "id": "integer", "folderWs": "integer?", "folderId": "integer?"},
			"immutable": [], "code": [],
			"facts": [{"name": "tags", "key": ["ws", "id"], "type": "set<string>", "relation": "key"}],
			"views": {"read": {
				"columns": ["ws", "id"], "boundary": [],
				"allow": [
					{"name": "public", "condition": {"in": [{"literal": "public"}, {"fact": "tags"}]}},
					{"name": "inFolder", "condition": {"visible": {"view": "folder.read", "via": ["folderWs", "folderId"]}}}
				],
				"deny": [{"name": "secret", "condition": {"in": [{"literal": "secret"}, {"fact": "tags"}]}}]
			}}
		}
	}
}`

func compositeBindings(schema string) lamassu.PostgresBindings {
	return lamassu.PostgresBindings{
		"folder": {Schema: schema, Table: "folder", Columns: nil, Timestamptz: nil, Facts: nil},
		"doc": {
			Schema: schema, Table: "doc", Columns: map[string]string{"folderWs": "folder_ws", "folderId": "folder_id"},
			Timestamptz: nil,
			Facts: map[string]lamassu.PostgresRelation{"tags": {
				Schema: schema, Table: "doc_tag", Key: map[string]string{"ws": "ws", "id": "id"}, Subject: "",
				Element: "tag", Fields: nil, Timestamptz: nil,
			}},
		},
	}
}

// compositeWorld is a random world of folders and documents, of every key (1 or 2, then 1 to 3), and the rows it
// inserts.
func compositeWorld(random *mathrand.Rand) (world, []map[string]any, []insert) {
	folders := worldResource{Rows: []map[string]any{}, Facts: nil}
	tags := map[string][]worldFact{}
	docs, inserts := make([]map[string]any, 0, 6), []insert{}
	maybeKey := func() any { return maybe(random, labInt(random, 1, 3)) }

	for _, workspace := range []int64{1, 2} {
		for _, key := range []int64{1, 2, 3} {
			folder := []any{workspace, key, maybe(random, func() any { return random.IntN(2) == 0 })}
			doc := []any{workspace, key, maybeKey(), maybeKey()}

			folders.Rows = append(folders.Rows, map[string]any{"ws": folder[0], "id": folder[1], "open": folder[2]})
			docs = append(docs, map[string]any{"ws": doc[0], "id": doc[1], "folderWs": doc[2], "folderId": doc[3]})
			inserts = append(inserts, insert{table: "folder", values: folder}, insert{table: "doc", values: doc})

			held := []string{}

			for _, tag := range []string{"public", "secret", "x"} {
				if random.IntN(2) == 0 {
					held = append(held, tag)
					inserts = append(inserts, insert{table: "doc_tag", values: []any{workspace, key, tag}})
				}
			}

			tags["tags"] = append(tags["tags"], worldFact{Key: map[string]any{"ws": workspace, "id": key}, Value: held})
		}
	}

	data := world{Facts: nil, Resources: map[string]worldResource{
		"folder": folders, "doc": {Rows: nil, Facts: tags},
	}}

	return data, docs, inserts
}

// compositeOrder is key order, or the key descending, at random.
func compositeOrder(random *mathrand.Rand) []lamassu.PageOrder {
	if random.IntN(2) == 0 {
		return nil
	}

	return []lamassu.PageOrder{
		{Column: "ws", Direction: lamassu.Desc, Nulls: ""}, {Column: "id", Direction: lamassu.Desc, Nulls: ""},
	}
}

func keysOf(rows []map[string]any) string {
	keys := make([][]any, len(rows))
	for index, row := range rows {
		keys[index] = []any{row["ws"], row["id"]}
	}

	return string(mustMarshal(keys))
}

func TestPostgresCompositeKeys(t *testing.T) {
	t.Parallel()

	ctx := t.Context()
	database := newLabDB(t)
	random := mathrand.New(mathrand.NewPCG(20261313, 4)) //nolint:gosec // Seeded, so every run draws the same

	var document map[string]any

	_ = json.Unmarshal([]byte(compositePolicy), &document)

	policy, err := lamassu.ParsePolicy([]byte(compositePolicy), nil)
	if err != nil {
		t.Fatal(err)
	}

	translator, err := lamassu.NewPostgresTranslator(policy, compositeBindings(database.schema))
	if err != nil {
		t.Fatal(err)
	}

	for range 100 {
		data, docs, inserts := compositeWorld(random)
		options := lamassu.PageQueryOptions{Limit: 1 + random.IntN(3), After: nil, Order: compositeOrder(random)}
		harness := &harness{log: nil, audit: nil}

		gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: 1}, Now: time.UnixMilli(0), Audit: noAudit, Sources: harness.sources(document, data),
		})
		if err != nil {
			t.Fatal(err)
		}

		scope, err := gate.Scope(ctx, "doc", []string{"read"})
		if err != nil || !scope.Exact {
			t.Fatalf("an exact scope: %v, %v", scope, err)
		}

		filtered, err := gate.Filter(ctx, "doc", docs, lamassu.Views{Required: []string{"read"}, Optional: nil})
		if err != nil {
			t.Fatal(err)
		}

		if len(options.Order) > 0 {
			slices.Reverse(filtered.Visible)
		}

		database.inTransaction(ctx, inserts, func(ctx context.Context, transaction pgx.Tx) {
			paged := database.pages(ctx, transaction, translator, scope, options, func([]map[string]any) {})
			if keysOf(paged) != keysOf(filtered.Visible) {
				t.Fatalf("pages of %v: want %s, got %s", options, keysOf(filtered.Visible), keysOf(paged))
			}
		})
	}
}

// TestAFactThatMatchesNoRowIsKnown compares a boolean relation with one matched on the subject, for a principal with
// none: the second is known to be false, so the scope is exact, and selects the rows the gate allows.
func TestAFactThatMatchesNoRowIsKnown(t *testing.T) {
	t.Parallel()

	database := newLabDB(t)

	for operator, want := range map[string][]int64{"ne": {2}, "eq": {1}} {
		pinned, starred := map[string]any{"fact": "pinned"}, map[string]any{"fact": "starred"}
		noRules := []any{}
		document := labDocument(map[string]any{
			"columns": []string{"id"}, "allow": noRules, "boundary": noRules,
			"deny": []any{map[string]any{"name": "compared", "condition": map[string]any{operator: []any{pinned, starred}}}},
		}, map[string]any{"columns": []string{"id"}, "allow": noRules, "deny": noRules, "boundary": noRules})

		policy, err := lamassu.ParsePolicy(mustMarshal(document), labRuleCode())
		if err != nil {
			t.Fatal(err)
		}

		// Item 1 is pinned, and starred by someone
		isFirst := answerEach(func(key map[string]any) any { return key["id"] == int64(1) })

		gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
			Principal: lamassu.UnboundedService{Name: "indexer", Reason: "reindex", Scope: []string{"item.base"}},
			Now:       time.UnixMilli(0), Audit: noAudit,
			Sources: lamassu.Sources{Facts: nil, Resources: map[string]lamassu.ResourceSources{"item": {
				Load: nil, Facts: map[string]lamassu.RowFactLoader{"pinned": isFirst, "starred": isFirst},
			}}},
		})
		if err != nil {
			t.Fatal(err)
		}

		scope, err := gate.Scope(t.Context(), "item", []string{"base"})
		if err != nil || !scope.Exact {
			t.Fatalf("%s: a scope that isn't exact: %s, %v", operator, mustMarshal(scope), err)
		}

		translator, err := lamassu.NewPostgresTranslator(policy, labBindings(database.schema))
		if err != nil {
			t.Fatal(err)
		}

		query, err := translator.Page(scope, lamassu.PageQueryOptions{Limit: 5, After: nil, Order: nil})
		if err != nil {
			t.Fatal(err)
		}

		itemRow := func(id int64) insert {
			return insert{table: "Item", values: []any{id, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil}}
		}
		inserts := []insert{
			itemRow(1), itemRow(2), {table: "pinned", values: []any{1}}, {table: "starred", values: []any{1, stranger}},
		}

		database.inTransaction(t.Context(), inserts, func(ctx context.Context, transaction pgx.Tx) {
			if got := idsOf(database.query(ctx, transaction, query.Text, query.Values)); !slices.Equal(got, want) {
				t.Errorf("%s: selects %v, not %v\n%s", operator, got, want, query.Text)
			}
		})
	}
}
