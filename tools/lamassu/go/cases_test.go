package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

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
	Fetch      string          `json:"fetch"`
	Limit      int             `json:"limit"`
	After      any             `json:"after"`
	BatchSize  int             `json:"batchSize"`
	MaxFetches int             `json:"maxFetches"`
	Count      int             `json:"count"`
	Value      any             `json:"value"`
	Result     json.RawMessage `json:"result"`
	Error      string          `json:"error"`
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
		source := lamassu.ResourceSources{Load: nil, Facts: map[string]lamassu.BatchLoader{}}

		for fact, entries := range held.Facts {
			source.Facts[fact] = func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) (
				[]lamassu.Answer, error,
			) {
				h.log = append(h.log, map[string]any{"resource": resource, "fact": fact, "keys": keys})
				answers := make([]lamassu.Answer, len(keys))

				for index, key := range keys {
					for _, entry := range entries {
						if sameKey(key, entry.Key) {
							answers[index] = lamassu.AnswerOf(entry.Value)
						}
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

func (h *harness) rowLoader(resource string, key []string, rows []map[string]any) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		h.log = append(h.log, map[string]any{"resource": resource, "keys": keys})
		answers := make([]lamassu.Answer, len(keys))

		for index, asked := range keys {
			answers[index] = lamassu.AnswerOf(nil)

			for _, row := range rows {
				if sameKey(asked, pickColumns(row, key)) {
					answers[index] = lamassu.AnswerOf(row)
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
func runCall(ctx context.Context, gate *lamassu.Gate, call vectorCall, fetcher lamassu.Fetcher) (any, error) {
	views := lamassu.Views{Views: call.Views, Optional: call.Optional}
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
		return runPaging(ctx, gate, call, fetcher)
	}
}

// runPaging runs a scope, page or count call, or an unchecked aggregate.
//
//nolint:wrapcheck // The harness checks the gate's own errors
func runPaging(ctx context.Context, gate *lamassu.Gate, call vectorCall, fetcher lamassu.Fetcher) (any, error) {
	switch call.Call {
	case "scope":
		return gate.Scope(ctx, call.Resource, call.Views)
	case "page":
		return gate.Page(ctx, call.Resource, lamassu.PageOptions{
			Views: lamassu.Views{Views: call.Views, Optional: call.Optional}, Fetch: fetcher,
			Cursor: lamassu.UnsafePlainCursors(), Limit: call.Limit, After: call.After, BatchSize: call.BatchSize,
			MaxFetches: call.MaxFetches,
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
// rows whatever after is (repeat), or one row too many (overfull).
func fetcherOf(behavior string, key []string, rows []map[string]any) lamassu.Fetcher {
	return func(_ context.Context, request lamassu.CandidateRequest) (lamassu.Candidates, error) {
		start := 0

		if request.After != nil && behavior != "repeat" {
			start = len(rows)

			for index, row := range rows {
				if sameKey(request.After, pickColumns(row, key)) {
					start = index + 1
				}
			}
		}

		size := request.Limit
		if behavior == "overfull" {
			size++
		}

		batch := rows[start:min(start+size, len(rows))]
		if behavior == "keys" {
			return lamassu.KeyCandidates(batch), nil
		}

		return lamassu.RowCandidates(batch), nil
	}
}

func pickColumns(row map[string]any, columns []string) map[string]any {
	out := map[string]any{}
	for _, column := range columns {
		out[column] = row[column]
	}

	return out
}

func checkCall(t *testing.T, gate *lamassu.Gate, index int, raw json.RawMessage,
	fetchers func(behavior, resource string) lamassu.Fetcher,
) {
	t.Helper()

	ctx := t.Context()

	var call vectorCall
	if err := json.Unmarshal(raw, &call); err != nil {
		t.Fatal(err)
	}

	label := "call " + strconv.Itoa(index) + " (" + call.Call + ")"
	result, err := runCall(ctx, gate, call, fetchers(call.Fetch, call.Resource))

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
}

// supported reports whether this harness can run a case: every call is one it runs, and Go can hold its principal.
func supported(test vectorCase) (bool, bool) {
	for _, raw := range test.Calls {
		var call vectorCall

		_ = json.Unmarshal(raw, &call) // Read again, and checked, when the call runs

		// The calls this harness runs so far: a case with any other call is skipped
		if !slices.Contains([]string{
			"filter", "require", "read", "explain", "fromKeys", "unsafeBypass", "fromCopies", "scope", "page",
			"countVisible", "countExact", "unsafeUncheckedAggregate",
		}, call.Call) {
			return false, true
		}
	}

	_, expressible := principalOf(test.Principal)

	return true, expressible
}

func runCase(t *testing.T, policies map[string]*lamassu.Policy, documents map[string]map[string]any,
	test vectorCase,
) {
	t.Helper()

	ctx := t.Context()
	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}
	principal, _ := principalOf(test.Principal)

	gate, err := lamassu.NewGate(ctx, policies[test.Policy], lamassu.GateOptions{
		Principal: principal, Now: test.Now, Sources: run.sources(documents[test.Policy], test.World),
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
		fetchers := func(behavior, resource string) lamassu.Fetcher {
			return fetcherOf(behavior, keyColumns(documents[test.Policy], resource), test.World.Resources[resource].Rows)
		}

		for index, call := range test.Calls {
			checkCall(t, gate, index, call, fetchers)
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
		if err := json.Unmarshal(raw, &document); err != nil {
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
		ran, skipped, inexpressible, calls, skippedCalls := 0, 0, 0, 0, 0

		for _, test := range file.Cases {
			isRun, isExpressible := supported(test)

			switch {
			case !isRun:
				skipped++
				skippedCalls += len(test.Calls)
			case !isExpressible:
				inexpressible++
				skippedCalls += len(test.Calls)
			default:
				ran++
				calls += len(test.Calls)

				t.Run(name+"/"+test.Name, func(t *testing.T) {
					t.Parallel()
					runCase(t, policies, documents, test)
				})
			}
		}

		t.Logf("%s: %d cases (%d calls) run; skipped %d cases with calls not yet supported and %d with a principal "+
			"Go can't hold (%d calls)", name, ran, calls, skipped, inexpressible, skippedCalls)
	}
}
