package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The case vectors (SPEC.md section 11), run on one gate per case with sources built from the case's world.

type vectorCall struct {
	Call     string         `json:"call"`
	Resource string         `json:"resource"`
	Rows     []any          `json:"rows"`
	Key      map[string]any `json:"key"`
	Keys     []any          `json:"keys"`
	Views    []string       `json:"views"`
	Optional []string       `json:"optional"`
	Mode     string         `json:"mode"`
	Reason   string         `json:"reason"`
	// The paging calls'
	Fetch      string       `json:"fetch"`
	Moves      []vectorMove `json:"moves"`
	Limit      int          `json:"limit"`
	After      any          `json:"after"`
	BatchSize  int          `json:"batchSize"`
	MaxFetches int          `json:"maxFetches"`
	// Order is a page's, read when the call runs: Go's types can't hold every order a vector writes
	Order json.RawMessage `json:"order"`
	Count int             `json:"count"`
	Value any             `json:"value"`
	// The write calls'
	Request writeRequest    `json:"request"`
	Returns []any           `json:"returns"`
	Given   json.RawMessage `json:"given"`
	Result  json.RawMessage `json:"result"`
	Error   string          `json:"error"`
}

// vectorMove is a row a concurrent update changes during a walk: from the fetcher's Fetch-th call on (counting from
// 1), the world's row of Key holds Set's values over its own, and comes last in the world's order (SPEC.md section 11).
type vectorMove struct {
	Fetch int            `json:"fetch"`
	Key   map[string]any `json:"key"`
	Set   map[string]any `json:"set"`
}

type worldFact struct {
	Key   map[string]any `json:"key"`
	Value any            `json:"value"`
}

type worldResource struct {
	Rows  []map[string]any       `json:"rows"`
	Facts map[string][]worldFact `json:"facts"`
}

type world struct {
	Facts     map[string]any           `json:"facts"`
	Resources map[string]worldResource `json:"resources"`
}

type vectorCase struct {
	Name        string            `json:"name"`
	Policy      string            `json:"policy"`
	World       world             `json:"world"`
	Principal   map[string]any    `json:"principal"`
	Now         int64             `json:"now"`
	CreateError string            `json:"createError"`
	Calls       []json.RawMessage `json:"calls"`
	Log         json.RawMessage   `json:"log"`
	Audit       json.RawMessage   `json:"audit"`
}

type casesFile struct {
	SpecVersion string       `json:"specVersion"`
	Cases       []vectorCase `json:"cases"`
}

func stringsOf(value any) []string {
	list, _ := value.([]any)
	out := make([]string, len(list))

	for index, item := range list {
		out[index], _ = item.(string)
	}

	return out
}

// principalOf is a vector's principal in Go, or false when Go's principals can't hold it: each kind has only its own
// fields.
//
//nolint:ireturn // Whichever principal the vector names
func principalOf(fields map[string]any) (lamassu.Principal, bool) {
	kind, _ := fields["kind"].(string)
	own := map[string][]string{
		"user":              {"kind", "id"},
		"delegated":         {"kind", "user", "agent", "scope"},
		"service":           {"kind", "name", "about", "scope"},
		"unbounded-service": {"kind", "name", "reason", "scope"},
	}

	for field := range fields {
		if !slices.Contains(own[kind], field) {
			return nil, false
		}
	}

	name, _ := fields["name"].(string)

	switch kind {
	case "user":
		return lamassu.User{ID: fields["id"]}, true
	case "delegated":
		agent, _ := fields["agent"].(string)

		return lamassu.Delegated{User: fields["user"], Agent: agent, Scope: stringsOf(fields["scope"])}, true
	case "service":
		return lamassu.Service{Name: name, About: fields["about"], Scope: stringsOf(fields["scope"])}, true
	default:
		reason, _ := fields["reason"].(string)

		return lamassu.UnboundedService{Name: name, Reason: reason, Scope: stringsOf(fields["scope"])}, true
	}
}

// sameKey compares a key the gate asked for with a key of the world as JSON values.
func sameKey(asked, held map[string]any) bool {
	return string(mustMarshal(asked)) == string(mustMarshal(held))
}

func mustMarshal(value any) []byte {
	data, _ := json.Marshal(value) //nolint:errchkjson // Vector values are plain JSON

	return data
}

// harness runs one case: its sources log every load, and its sink keeps every audit entry.
type harness struct {
	log   []any
	audit []lamassu.AuditEntry
}

func (h *harness) sources(policy map[string]any, data world) lamassu.Sources {
	sources := lamassu.Sources{Facts: map[string]lamassu.FactLoader{}, Resources: map[string]lamassu.ResourceSources{}}

	for name, value := range data.Facts {
		sources.Facts[name] = func(context.Context, lamassu.LoaderContext) (any, error) {
			h.log = append(h.log, map[string]any{"fact": name})

			return value, nil
		}
	}

	for resource, held := range data.Resources {
		source := lamassu.ResourceSources{Load: nil, Facts: map[string]lamassu.RowFactLoader{}}

		for fact, entries := range held.Facts {
			source.Facts[fact] = func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) (
				[]lamassu.Answer, error,
			) {
				h.log = append(h.log, map[string]any{"resource": resource, "fact": fact, "keys": keys})
				answers := []lamassu.Answer{}

				// In the world's order, which isn't the keys'
				for _, entry := range entries {
					if slices.ContainsFunc(keys, func(key map[string]any) bool { return sameKey(key, entry.Key) }) {
						answers = append(answers, lamassu.Answer{Key: entry.Key, Value: entry.Value})
					}
				}

				return answers, nil
			}
		}

		if held.Rows != nil {
			source.Load = h.rowLoader(resource, keyColumns(policy, resource), held.Rows)
		}

		sources.Resources[resource] = source
	}

	return sources
}

func keyColumns(policy map[string]any, resource string) []string {
	resources, _ := policy["resources"].(map[string]any)
	declaration, _ := resources[resource].(map[string]any)

	return stringsOf(declaration["key"])
}

func (h *harness) rowLoader(resource string, key []string, rows []map[string]any) lamassu.RowLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]map[string]any, error) {
		h.log = append(h.log, map[string]any{"resource": resource, "keys": keys})
		answers := make([]map[string]any, len(keys))

		for index, asked := range keys {
			for _, row := range rows {
				if sameKey(asked, pickColumns(row, key)) {
					answers[index] = row
				}
			}
		}

		return answers, nil
	}
}

func (h *harness) sink(_ context.Context, entry lamassu.AuditEntry) error {
	h.audit = append(h.audit, entry)

	return nil
}

// errorKind is the kind the vectors record for an error.
func errorKind(err error) string {
	if errors.Is(err, errThrown) {
		return "thrown"
	}

	var lamassuErr *lamassu.Error
	if errors.As(err, &lamassuErr) {
		return string(lamassuErr.Kind)
	}

	return "unexpected: " + err.Error()
}

// objects are a vector's rows or keys in Go: an element that isn't an object is a nil map, which the gate refuses as
// it refuses a value that isn't an object.
func objects(values []any) []map[string]any {
	out := make([]map[string]any, len(values))
	for index, value := range values {
		out[index], _ = value.(map[string]any)
	}

	return out
}

// runCall runs one call, returning its result as the vectors record it.
//
//nolint:wrapcheck // The harness checks the gate's own errors
func runCall(ctx context.Context, run *caseRun, call vectorCall) (any, error) {
	gate := run.gate
	views := lamassu.Views{Required: call.Views, Optional: call.Optional}
	rows, keys := objects(call.Rows), objects(call.Keys)

	switch call.Call {
	case "filter":
		return gate.Filter(ctx, call.Resource, rows, views)
	case "require":
		return gate.Require(ctx, call.Resource, rows, views)
	case "read":
		return gate.Read(ctx, call.Resource, call.Key, views)
	case "explain":
		return gate.Explain(ctx, call.Resource, rows, views)
	case "fromCopies":
		return gate.FromCopies(ctx, call.Resource, rows, views)
	case "fromKeys":
		result, err := gate.FromKeys(ctx, call.Resource, keys, views, lamassu.KeysMode(call.Mode))
		if call.Mode == string(lamassu.KeysRequire) {
			return result.Visible, err
		}

		return result, err
	case "unsafeBypass":
		return gate.UnsafeBypass(ctx, call.Resource, rows, call.Reason)
	default:
		return run.other(ctx, call)
	}
}

// other runs a write call, or a scope, page or count call.
func (r *caseRun) other(ctx context.Context, call vectorCall) (any, error) {
	if slices.Contains([]string{"authorize", "authorizeMany", "apply", "unsafeRawWrite"}, call.Call) {
		return r.write(ctx, call)
	}

	order, expressible := orderOf(call.Call, call.Order, call.Optional)
	if !expressible {
		return nil, errRefusedByType
	}

	return runPaging(ctx, r.gate, call, order, r.fetchers(call.Fetch, call.Resource, call.Moves))
}

// writeRequest is a write call's request, of either call: a field the vector leaves out is nil.
type writeRequest struct {
	Op         string           `json:"op"`
	Row        map[string]any   `json:"row"`
	Key        map[string]any   `json:"key"`
	Rows       []map[string]any `json:"rows"`
	Keys       []map[string]any `json:"keys"`
	Patch      map[string]any   `json:"patch"`
	Views      []string         `json:"views"`
	Optional   []string         `json:"optional"`
	Mode       string           `json:"mode"`
	OnConflict *struct {
		Op    string         `json:"op"`
		Patch map[string]any `json:"patch"`
	} `json:"onConflict"`
}

// caseRun is one case's gate and what its calls share: the fetchers of its world, and its last approval.
type caseRun struct {
	gate     *lamassu.Gate
	fetchers func(behavior, resource string, moves []vectorMove) lamassu.Fetcher
	approval *lamassu.Approval
	// given is what the last apply's applier was called with, nil when it wasn't called.
	given any
}

// write runs a write call. An approval is kept for the apply calls after it.
//
//nolint:wrapcheck // The harness checks the gate's own errors
func (r *caseRun) write(ctx context.Context, call vectorCall) (any, error) {
	request := call.Request

	switch call.Call {
	case "authorize":
		single := lamassu.WriteRequest{
			Op: request.Op, Row: request.Row, Key: request.Key, Patch: request.Patch, Views: request.Views,
			Optional: request.Optional, OnConflict: nil,
		}
		if request.OnConflict != nil {
			single.OnConflict = &lamassu.OnConflict{Op: request.OnConflict.Op, Patch: request.OnConflict.Patch}
		}

		decided, err := r.gate.Authorize(ctx, call.Resource, single)
		r.keep(decided.Approval)

		return withoutMessage(decided, err)
	case "authorizeMany":
		decided, err := r.gate.AuthorizeMany(ctx, call.Resource, lamassu.WriteManyRequest{
			Op: request.Op, Rows: request.Rows, Keys: request.Keys, Patch: request.Patch, Views: request.Views,
			Optional: request.Optional, Mode: lamassu.WriteMode(request.Mode),
		})
		r.keep(decided.Approval)

		return withoutMessage(decided, err)
	case "apply":
		r.given = nil

		return r.gate.Apply(ctx, r.approval, func(_ context.Context, write lamassu.ApplierInput) ([]map[string]any, error) {
			r.given = write

			return objects(call.Returns), nil
		})
	default:
		return lamassu.UnsafeRawWrite(ctx, r.gate, call.Resource, call.Reason,
			func(context.Context) (any, error) { return call.Value, nil })
	}
}

func (r *caseRun) keep(approval *lamassu.Approval) {
	if approval != nil {
		r.approval = approval
	}
}

// withoutMessage is a write's outcome as the vectors record it: an invalid one without its message, which isn't
// specified.
func withoutMessage(decided any, err error) (any, error) {
	var fields map[string]any

	_ = json.Unmarshal(mustMarshal(decided), &fields)
	delete(fields, "message")

	return fields, err
}

// runPaging runs a scope, page or count call, or an unchecked aggregate.
//
//nolint:wrapcheck // The harness checks the gate's own errors
func runPaging(ctx context.Context, gate *lamassu.Gate, call vectorCall, order []lamassu.PageOrder,
	fetcher lamassu.Fetcher,
) (any, error) {
	switch call.Call {
	case "scope":
		return gate.Scope(ctx, call.Resource, call.Views)
	case "page":
		return gate.Page(ctx, call.Resource, lamassu.PageOptions{
			Views: lamassu.Views{Required: call.Views, Optional: call.Optional}, Fetch: fetcher,
			Cursor: lamassu.UnsafePlainCursors(), Limit: call.Limit, After: call.After, BatchSize: call.BatchSize,
			MaxFetches: call.MaxFetches, Order: order,
		})
	case "countVisible":
		return gate.CountVisible(ctx, call.Resource, lamassu.CountOptions{
			Views: call.Views, Fetch: fetcher, Cursor: lamassu.UnsafePlainCursors(), After: call.After,
			BatchSize: call.BatchSize, MaxFetches: call.MaxFetches,
		})
	case "countExact":
		return gate.CountExact(ctx, call.Resource, call.Views, func(context.Context, lamassu.Scope) (int, error) {
			return call.Count, nil
		})
	default:
		return lamassu.UnsafeUncheckedAggregate(ctx, gate, call.Resource, call.Reason,
			func(context.Context) (any, error) { return call.Value, nil })
	}
}

// fetcherOf is a paging call's fetcher over the world's rows of its resource, in the world's order (SPEC.md section
// 11): its batch starts after the row whose key is after, and is, by behavior, the next rows, their keys, the first
// rows whatever after is (repeat), or one row too many (overfull). With an order, the rows are sorted by it, then by
// key, and the batch starts at the first row after the position, whether or not a row has it. Its moves change the
// rows it fetches from as they come due.
func fetcherOf(behavior string, key []string, rows []map[string]any, moves []vectorMove) lamassu.Fetcher {
	fetches := 0

	return func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		fetches++
		ordered, start := batchStart(behavior, key, moved(rows, key, moves, fetches), request)

		size := request.Limit
		if behavior == "overfull" {
			size++
		}

		batch := ordered[start:min(start+size, len(ordered))]
		if behavior == "keys" {
			return lamassu.KeyCandidates(batch), nil
		}

		return lamassu.RowCandidates(batch), nil
	}
}

// moved is the world's rows as a fetcher's fetch-th call sees them: each move due by then, in the order listed, sets
// its row's values and moves it last. The world's own rows are never changed, as loaders read them as they are.
func moved(rows []map[string]any, key []string, moves []vectorMove, fetch int) []map[string]any {
	out := slices.Clone(rows)

	for _, move := range moves {
		if move.Fetch > fetch {
			continue
		}

		index := slices.IndexFunc(out, func(row map[string]any) bool { return sameKey(pickColumns(row, key), move.Key) })
		if index < 0 {
			continue
		}

		row := maps.Clone(out[index])
		maps.Copy(row, move.Set)
		out = append(slices.Delete(out, index, index+1), row)
	}

	return out
}

// batchStart is the rows in the request's order, and the index of the batch's first.
func batchStart(behavior string, key []string, rows []map[string]any, request lamassu.CandidateRequest) (
	[]map[string]any, int,
) {
	if len(request.Order) > 0 {
		rows = sortedRows(rows, request.Order, key)
	}

	switch {
	case request.After == nil || behavior == "repeat":
		return rows, 0
	case len(request.Order) > 0:
		return rows, afterPosition(rows, request.After, request.Order, key)
	default:
		start := len(rows)

		for index, row := range rows {
			if sameKey(request.After, pickColumns(row, key)) {
				start = index + 1
			}
		}

		return rows, start
	}
}

func pickColumns(row map[string]any, columns []string) map[string]any {
	out := map[string]any{}
	for _, column := range columns {
		out[column] = row[column]
	}

	return out
}

func checkCall(t *testing.T, run *caseRun, index int, raw json.RawMessage) {
	t.Helper()

	ctx := t.Context()

	var call vectorCall
	if err := decodeVector(raw, &call); err != nil {
		t.Fatal(err)
	}

	label := "call " + strconv.Itoa(index) + " (" + call.Call + ")"
	result, err := runCall(ctx, run, call)

	var lamassuErr *lamassu.Error
	if errors.As(err, &lamassuErr) && lamassuErr.Kind == lamassu.KindDenied {
		result = map[string]any{"error": "denied", "verdicts": lamassuErr.Verdicts}
		err = nil
	}

	switch {
	case err != nil:
		if call.Error != errorKind(err) {
			t.Errorf("%s: want %q, got %v", label, call.Error, err)
		}
	case call.Error != "":
		t.Errorf("%s: want a %s error, got %s", label, call.Error, mustMarshal(result))
	default:
		sameJSON(t, label, result, call.Result)
	}

	if call.Call == "apply" {
		checkGiven(t, label, run.given, call.Given)
	}
}

// checkGiven checks what an applier was called with, and that it wasn't called when the vector has nothing.
func checkGiven(t *testing.T, label string, given any, want json.RawMessage) {
	t.Helper()

	if want == nil {
		if given != nil {
			t.Errorf("%s: the applier was called with %s", label, mustMarshal(given))
		}

		return
	}

	sameJSON(t, label+" given", given, want)
}

// supported counts a case's calls whose request Go's types rule out, which run as usage errors (see orderOf), and
// reports whether Go can hold the case's principal. A call the harness doesn't know fails the test.
func supported(t *testing.T, test vectorCase) (int, bool) {
	t.Helper()

	refused := 0

	for _, raw := range test.Calls {
		var call struct {
			Call     string          `json:"call"`
			Order    json.RawMessage `json:"order"`
			Optional []string        `json:"optional"`
		}

		_ = json.Unmarshal(raw, &call) // Read again, and checked, when the call runs

		if !slices.Contains([]string{
			"filter", "require", "read", "explain", "fromKeys", "unsafeBypass", "fromCopies", "scope", "page",
			"countVisible", "countExact", "unsafeUncheckedAggregate", "authorize", "authorizeMany", "apply",
			"unsafeRawWrite",
		}, call.Call) {
			t.Errorf("%s: the harness doesn't run %q calls", test.Name, call.Call)
		}

		if call.Call == "page" || call.Call == "countVisible" {
			if _, ok := orderOf(call.Call, call.Order, call.Optional); !ok {
				refused++
			}
		}
	}

	_, expressible := principalOf(test.Principal)

	return refused, expressible
}

func runCase(t *testing.T, policies map[string]*lamassu.Policy, documents map[string]map[string]any,
	test vectorCase,
) {
	t.Helper()

	ctx := t.Context()
	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}
	principal, _ := principalOf(test.Principal)

	gate, err := lamassu.NewGate(ctx, policies[test.Policy], lamassu.GateOptions{
		Principal: principal, Now: time.UnixMilli(test.Now), Sources: run.sources(documents[test.Policy], test.World),
		Audit: run.sink,
	})

	switch {
	case test.CreateError != "":
		if err == nil || errorKind(err) != test.CreateError {
			t.Errorf("creating the gate: want %q, got %v", test.CreateError, err)
		}
	case err != nil:
		t.Fatalf("creating the gate: %v", err)
	default:
		calls := &caseRun{gate: gate, approval: nil, given: nil, fetchers: func(
			behavior, resource string, moves []vectorMove,
		) lamassu.Fetcher {
			return fetcherOf(behavior, keyColumns(documents[test.Policy], resource), test.World.Resources[resource].Rows,
				moves)
		}}

		for index, call := range test.Calls {
			checkCall(t, calls, index, call)
		}
	}

	sameJSON(t, "log", run.log, test.Log)
	sameJSON(t, "audit", run.audit, test.Audit)
}

func readDocuments(t *testing.T) map[string]map[string]any {
	t.Helper()

	var file policiesFile

	readVectors(t, "policies.json", &file)

	out := map[string]map[string]any{}

	for policyID, raw := range file.Policies {
		var document map[string]any
		if err := decodeVector(raw, &document); err != nil {
			t.Fatal(err)
		}

		out[policyID] = document
	}

	return out
}

func TestCases(t *testing.T) {
	t.Parallel()

	policies := readPolicies(t)
	documents := readDocuments(t)

	entries, err := os.ReadDir(filepath.Join("..", "test-vectors", "data", "cases"))
	if err != nil {
		t.Fatal(err)
	}

	for _, entry := range entries {
		var file casesFile

		readVectors(t, filepath.Join("cases", entry.Name()), &file)

		name := strings.TrimSuffix(entry.Name(), ".json")
		ran, refused, inexpressible, calls, skippedCalls := 0, 0, 0, 0, 0

		for _, test := range file.Cases {
			refusedByType, isExpressible := supported(t, test)

			switch {
			case !isExpressible:
				inexpressible++
				skippedCalls += len(test.Calls)
			default:
				ran++
				calls += len(test.Calls)
				refused += refusedByType

				t.Run(name+"/"+test.Name, func(t *testing.T) {
					t.Parallel()
					runCase(t, policies, documents, test)
				})
			}
		}

		t.Logf("%s: %d cases (%d calls, %d of them a request Go's types rule out) run; skipped %d cases with a "+
			"principal Go can't hold (%d calls)", name, ran, calls, refused, inexpressible, skippedCalls)
	}
}
