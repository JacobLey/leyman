package idempotencykeys

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
)

// ProblemKind is why [Keys.Handle] answered a request itself.
type ProblemKind string

const (
	// ProblemMissingKey is a request without a key, for an operation that requires one: a 400.
	ProblemMissingKey ProblemKind = "missing-key"
	// ProblemInvalidKey is an Idempotency-Key header that can't be read: a 400.
	ProblemInvalidKey ProblemKind = "invalid-key"
	// ProblemConflict is a request whose key is still running, after waiting for it ran out: a 409.
	ProblemConflict ProblemKind = "conflict"
	// ProblemMismatch is a key used on a different request: a 422.
	ProblemMismatch ProblemKind = "mismatch"
)

// ProblemWriter answers a request with a problem.
type ProblemWriter func(w http.ResponseWriter, r *http.Request, kind ProblemKind)

// ErrorHandler answers a request that [Keys.Handle] couldn't handle, before it ran: its body couldn't be read, or the
// store failed, so it never runs unprotected.
type ErrorHandler func(w http.ResponseWriter, r *http.Request, err error)

// WithProblem answers each problem of [Keys.Handle]. [WriteProblem] by default.
func WithProblem(problem ProblemWriter) Option {
	return func(k *Keys) { k.problem = problem }
}

// WithErrorHandler answers a request that [Keys.Handle] couldn't handle. By default, a body over an
// [net/http.MaxBytesReader]'s limit is a 413 problem document, and any other error a 500.
func WithErrorHandler(handler ErrorHandler) Option {
	return func(k *Keys) { k.errorHandler = handler }
}

// HandleOptions identify a request's key in [Keys.Handle].
type HandleOptions struct {
	// Scope is who is calling: a user or tenant id. Not empty.
	Scope string
	// Operation is which operation the request is for, e.g. an OpenAPI operationId, or "" for none.
	Operation string
	// Required is whether a request without a key is a 400. Otherwise it runs as it would without the library.
	Required bool
}

type problemDocument struct {
	Type   string `json:"type"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Status int    `json:"status"`
}

// problem is a problem document with no type of its own, so its title is its status's, as RFC 9110 names it:
// https://www.rfc-editor.org/rfc/rfc9457#section-4.2.1
func problem(status int, title, detail string) problemDocument {
	return problemDocument{Type: "about:blank", Title: title, Detail: detail, Status: status}
}

// WriteProblem is the default answer to each problem: an RFC 9457 problem document
// (https://www.rfc-editor.org/rfc/rfc9457), with the status code the IETF draft gives
// (https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-09).
func WriteProblem(writer http.ResponseWriter, _ *http.Request, kind ProblemKind) {
	var document problemDocument

	switch kind {
	case ProblemMissingKey:
		document = problem(http.StatusBadRequest, "Bad Request", "This operation requires an Idempotency-Key header.")
	case ProblemInvalidKey:
		document = problem(
			http.StatusBadRequest,
			"Bad Request",
			"The Idempotency-Key header must be one key of 1 to 255 printable ASCII characters, or a Structured Field String holding one.",
		)
	case ProblemConflict:
		document = problem(http.StatusConflict, "Conflict", "A request with this Idempotency-Key is still being processed.")
	case ProblemMismatch:
		document = problem(http.StatusUnprocessableEntity, "Unprocessable Content", "This Idempotency-Key was already used on a different request.")
	}

	writeProblemDocument(writer, document)
}

func writeProblemDocument(writer http.ResponseWriter, document problemDocument) {
	writer.Header().Set("Content-Type", "application/problem+json")
	writer.WriteHeader(document.Status)
	_ = json.NewEncoder(writer).Encode(document) //nolint:errchkjson // A failed write is the client's, with no one to tell
}

func defaultErrorHandler(writer http.ResponseWriter, _ *http.Request, err error) {
	if tooLarge := new(http.MaxBytesError); errors.As(err, &tooLarge) {
		writeProblemDocument(writer, problem(http.StatusRequestEntityTooLarge, "Content Too Large", "The request body is too large."))

		return
	}

	writeProblemDocument(writer, problem(http.StatusInternalServerError, "Internal Server Error", "The request could not be handled."))
}

// Middleware is [Keys.Handle] as net/http middleware, with each request's options from options (its scope from
// authentication that ran before it, its operation from its route).
func (k *Keys) Middleware(options func(r *http.Request) HandleOptions) func(next http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			k.Handle(w, r, options(r), next)
		})
	}
}

// Handle serves a request: it reads its Idempotency-Key header, runs next for the first request with the key, and
// stores its response by the respond policy. A replay has the header Idempotent-Replayed: true.
//
// The fingerprint is the method, the request target ([RequestTarget] of the raw target, so "/a/../notes" and "/notes"
// are one), the headers named by [WithFingerprintHeaders] (Host from the request's Host), and the body. Handle reads
// the whole body, and next gets it unread, so put a body-size limit ([net/http.MaxBytesReader]) before it.
//
// next writes to a recorder, so its response is buffered and sent once it returns: it can't flush, hijack the
// connection, or send informational (1xx) responses. Otherwise the recorder does what a server's writer does: it has the
// headers set by middleware before this one, to add to, replace or delete, it refuses a body on a 204, 205 or 304 with
// [net/http.ErrBodyNotAllowed], and it detects a Content-Type that next didn't set.
//
// The headers next set or changed are stored, and a replay sends them in place of any of the same name. One it left as
// middleware set it (a request id, CORS) is not, so each response has its own, and one it deleted isn't deleted from a replay. Go's Header is a map, so headers are
// stored in byte order of their lower-case names (names differing only in case in byte order), each name's values in
// order.
//
// Once a request with a key runs, it runs to its end: its context has the caller's values, but neither its cancellation
// nor its deadline, so a caller that hangs up doesn't stop next halfway, with that failure stored as the answer to every
// retry. A handler that needs a deadline sets its own, below the lease, and one that may run longer than the lease renews
// it with [Renew]. A caller that hangs up while its request waits on another ends the wait.
//
// A request without a key runs as is, unless Required. When next panics, the attempt doesn't end: its lease runs out,
// and a later request with the key runs. When the response can't be stored ([ErrUnsendableResponse]) or the store
// fails to complete or release it, it is still sent, the failure goes to the [WithOnError] hook, and the attempt is
// left to its lease.
func (k *Keys) Handle(writer http.ResponseWriter, request *http.Request, options HandleOptions, next http.Handler) {
	values := request.Header.Values("Idempotency-Key")
	if len(values) == 0 {
		if options.Required {
			k.problem(writer, request, ProblemMissingKey)
		} else {
			next.ServeHTTP(writer, request)
		}

		return
	}

	key, err := ParseKey(values)
	if err != nil {
		k.problem(writer, request, ProblemInvalidKey)

		return
	}

	var body []byte
	if request.Body != nil {
		body, err = io.ReadAll(request.Body)
		if err != nil {
			k.errorHandler(writer, request, err)

			return
		}
	}

	k.handleKey(writer, request, BeginParams{
		Scope:       options.Scope,
		Operation:   options.Operation,
		Key:         key,
		Fingerprint: k.fingerprint(request, body),
	}, body, next)
}

func (k *Keys) handleKey(
	writer http.ResponseWriter,
	request *http.Request,
	params BeginParams,
	body []byte,
	next http.Handler,
) {
	result, err := k.Begin(request.Context(), params)
	if err != nil {
		k.errorHandler(writer, request, err)

		return
	}

	switch result.Outcome {
	case OutcomeReplay:
		writeReplay(writer, *result.Response)
	case OutcomeConflict:
		k.problem(writer, request, ProblemConflict)
	case OutcomeMismatch:
		k.problem(writer, request, ProblemMismatch)
	case OutcomeRun:
		k.run(writer, request, result.Attempt, body, next)
	}
}

type attemptKey struct{}

// Renew renews the lease of the request being handled by [Keys.Handle], from the context its handler was given, so it runs
// out a lease from now, as [Attempt.Renew] does. It is for a handler that may run longer than the lease, called between
// its steps, more often than that.
//
// It returns whether the request still holds its key, false once another took over (or the key expired), so the handler
// should stop. A request without a key has no lease, so it returns true.
func Renew(ctx context.Context) (bool, error) {
	attempt, ok := ctx.Value(attemptKey{}).(*Attempt)
	if !ok {
		return true, nil
	}

	return attempt.Renew(ctx)
}

func (k *Keys) run(writer http.ResponseWriter, request *http.Request, attempt *Attempt, body []byte, next http.Handler) {
	// A caller that hangs up must not stop the handler halfway: whatever it answers then is every retry's answer
	ctx := context.WithValue(context.WithoutCancel(request.Context()), attemptKey{}, attempt)
	run := request.WithContext(ctx)
	run.Body = io.NopCloser(bytes.NewReader(body))
	before := writer.Header().Clone()
	recorder := &recorder{header: writer.Header().Clone(), sent: nil, body: bytes.Buffer{}, status: 0}
	next.ServeHTTP(recorder, run)
	response := recorder.response(before)

	if _, err := attempt.Respond(ctx, response); err != nil {
		k.onError(err, attempt.Identity())
	}

	header := writer.Header()
	clear(header)
	maps.Copy(header, recorder.sent)
	writer.WriteHeader(response.Status)
	_, _ = writer.Write(response.Body)
}

func (k *Keys) fingerprint(request *http.Request, body []byte) string {
	headers := request.Header
	// Go moves Host out of the headers, where fetch's Request has it
	if slices.ContainsFunc(k.fingerprintHeaders, func(name string) bool { return strings.EqualFold(name, "host") }) {
		headers = headers.Clone()
		headers.Set("Host", request.Host)
	}

	target := request.RequestURI
	if target == "" {
		// A request built for a handler, not read by a server
		target = request.URL.RequestURI()
	}

	return ComputeFingerprint(FingerprintInput{
		Headers: headers,
		Method:  request.Method,
		Target:  RequestTarget(target),
		Named:   k.fingerprintHeaders,
		Body:    body,
	})
}

func writeReplay(writer http.ResponseWriter, response StoredResponse) {
	header := writer.Header()
	for _, pair := range response.Headers {
		header.Del(pair[0])
	}

	for _, pair := range response.Headers {
		header.Add(pair[0], pair[1])
	}

	if _, isSet := header[contentType]; !isSet {
		// The first response had none, which a server would otherwise make up: https://pkg.go.dev/net/http#ResponseWriter
		header[contentType] = nil
	}

	header.Set("Idempotent-Replayed", "true")
	writer.WriteHeader(response.Status)
	_, _ = writer.Write(response.Body)
}

const contentType = "Content-Type"

// recorder buffers a handler's response, as [Keys.Handle] stores it before sending it.
type recorder struct {
	header http.Header
	// sent is the header when the response was written, as a server sends it: later changes aren't sent
	sent   http.Header
	body   bytes.Buffer
	status int
}

func (rec *recorder) Header() http.Header {
	return rec.header
}

func (rec *recorder) WriteHeader(status int) {
	// Informational responses can't be replayed, and a server takes only the first final status
	if rec.status != 0 || (status >= http.StatusContinue && status < http.StatusOK) {
		return
	}

	rec.status = status
	rec.sent = rec.header.Clone()
}

func (rec *recorder) Write(data []byte) (int, error) {
	rec.WriteHeader(http.StatusOK)

	if hasNoBody(rec.status) {
		return 0, http.ErrBodyNotAllowed
	}

	_, _ = rec.body.Write(data) // Never fails: it panics when out of memory

	return len(data), nil
}

// detectContentType sets the Content-Type a server would detect as it sends the response, so a replay has it too:
// https://pkg.go.dev/net/http#ResponseWriter
func (rec *recorder) detectContentType() {
	_, isSet := rec.sent[contentType]
	if !isSet && rec.body.Len() > 0 && rec.sent.Get("Content-Encoding") == "" {
		rec.sent.Set(contentType, http.DetectContentType(rec.body.Bytes()))
	}
}

// response is the response to store, once the handler is done: with the headers that aren't as they were before it.
func (rec *recorder) response(before http.Header) StoredResponse {
	rec.WriteHeader(http.StatusOK)
	rec.detectContentType()
	// Names differing only in case, which a handler can only set by writing to the map directly, are told apart by their
	// bytes, so the order is total and the map's random order never shows
	names := slices.SortedFunc(maps.Keys(rec.sent), func(a, b string) int {
		return cmp.Or(strings.Compare(strings.ToLower(a), strings.ToLower(b)), strings.Compare(a, b))
	})

	var headers [][2]string

	for _, name := range names {
		if values, isSet := before[name]; isSet && slices.Equal(values, rec.sent[name]) {
			continue
		}

		for _, value := range rec.sent[name] {
			headers = append(headers, [2]string{name, value})
		}
	}

	return StoredResponse{Headers: headers, Body: rec.body.Bytes(), Status: rec.status}
}
