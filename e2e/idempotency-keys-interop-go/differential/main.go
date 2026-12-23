// Command differential runs the Go implementation of idempotency-keys on inputs read from stdin, for the differential
// tests of the interop e2e (e2e/idempotency-keys-interop), which run the TypeScript implementation and a model of the
// spec on the same inputs and compare.
//
// Each line of stdin is one JSON case, and each line of stdout its result, in order. Every string of a case is base64
// (b64), as encoding/json reads []byte, so it can hold bytes that aren't UTF-8. A case is one of:
//
//	{"op": "target", "raw": b64}
//	    RequestTarget of a raw request target: {"target": string}
//	{"op": "key", "values": [b64...]}
//	    ParseKey of the Idempotency-Key header's values: {"key": string}, {} without a header, or {"error": true}
//	{"op": "identity", "scope": b64, "operation": b64 | null, "key": b64}
//	    ComputeIdentity: {"identity": hex}
//	{"op": "fingerprint", "method": b64, "target": b64, "headers": [[b64, b64]...], "named": [b64...], "body": b64}
//	    ComputeFingerprint, each header's values in order under its name as given: {"fingerprint": hex}
//	{"op": "handle", "method": b64, "target": b64, "headers": [[b64, b64]...], "body": b64,
//	 "scope": b64, "operation": b64 | null, "named": [b64...]}
//	    The request written out as HTTP/1.1 (with a Host header unless it has one, and a Content-Length), read back
//	    with net/http's ReadRequest, as a server reads it, then served by Keys.Handle with those fingerprint headers,
//	    on a store that records the claim: {"outcome": o, "identity": hex, "fingerprint": hex}, where o is
//	    "parser-rejected" (ReadRequest refused it), "no-key", "invalid-key", "option-error" (Begin refused the scope,
//	    operation or key) or "claimed" (with the identity and fingerprint claimed).
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"

	idempotencykeys "github.com/JacobLey/leyman/tools/idempotency-keys/go"
)

// A line is as long as its case, whose body can be large.
const maxLine = 64 << 20

var errUnknownOp = errors.New("unknown op")

type input struct {
	Operation *[]byte     `json:"operation"`
	Op        string      `json:"op"`
	Method    []byte      `json:"method"`
	Raw       []byte      `json:"raw"`
	Target    []byte      `json:"target"`
	Scope     []byte      `json:"scope"`
	Key       []byte      `json:"key"`
	Body      []byte      `json:"body"`
	Values    [][]byte    `json:"values"`
	Headers   [][2][]byte `json:"headers"`
	Named     [][]byte    `json:"named"`
}

type output struct {
	Key         *string `json:"key,omitempty"`
	Target      *string `json:"target,omitempty"`
	Identity    string  `json:"identity,omitempty"`
	Fingerprint string  `json:"fingerprint,omitempty"`
	Outcome     string  `json:"outcome,omitempty"`
	Error       bool    `json:"error,omitempty"`
}

func main() {
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(nil, maxLine)

	writer := bufio.NewWriter(out)
	encoder := json.NewEncoder(writer)
	encoder.SetEscapeHTML(false)

	for scanner.Scan() {
		var item input
		if err := json.Unmarshal(scanner.Bytes(), &item); err != nil {
			return fmt.Errorf("reading a case: %w", err)
		}

		result, err := runCase(item)
		if err != nil {
			return err
		}

		if err := encoder.Encode(result); err != nil {
			return fmt.Errorf("writing a result: %w", err)
		}

		// Each result once it is ready, so a driver waiting on it never waits on the buffer
		if err := writer.Flush(); err != nil {
			return fmt.Errorf("writing a result: %w", err)
		}
	}

	if err := scanner.Err(); err != nil {
		return fmt.Errorf("reading stdin: %w", err)
	}

	return nil
}

func runCase(item input) (output, error) {
	switch item.Op {
	case "target":
		target := idempotencykeys.RequestTarget(string(item.Raw))

		return output{Target: &target}, nil //nolint:exhaustruct_v5 // Only the target
	case "key":
		return parseKey(item.Values), nil
	case "identity":
		return output{Identity: identity(item)}, nil //nolint:exhaustruct_v5 // Only the identity
	case "fingerprint":
		return output{Fingerprint: fingerprint(item)}, nil //nolint:exhaustruct_v5 // Only the fingerprint
	case "handle":
		return handle(item)
	default:
		return output{}, fmt.Errorf("%w: %q", errUnknownOp, item.Op)
	}
}

// stringsOf converts byte strings to strings.
func stringsOf(raw [][]byte) []string {
	values := make([]string, 0, len(raw))
	for _, value := range raw {
		values = append(values, string(value))
	}

	return values
}

func parseKey(values [][]byte) output {
	key, err := idempotencykeys.ParseKey(stringsOf(values))
	if err != nil {
		return output{Error: true} //nolint:exhaustruct_v5 // Only the error
	}

	// No header is no key, which ParseKey gives as ""
	if len(values) == 0 {
		return output{} //nolint:exhaustruct_v5 // No key
	}

	return output{Key: &key} //nolint:exhaustruct_v5 // Only the key
}

func identity(item input) string {
	var operation *string

	if item.Operation != nil {
		value := string(*item.Operation)
		operation = &value
	}

	return idempotencykeys.ComputeIdentity(idempotencykeys.IdentityInput{
		Operation: operation,
		Scope:     string(item.Scope),
		Key:       string(item.Key),
	})
}

func fingerprint(item input) string {
	headers := http.Header{}

	// Under each name as given, not canonicalized: the function takes any Header
	for _, pair := range item.Headers {
		name := string(pair[0])
		headers[name] = append(headers[name], string(pair[1]))
	}

	return idempotencykeys.ComputeFingerprint(idempotencykeys.FingerprintInput{
		Headers: headers,
		Method:  string(item.Method),
		Target:  string(item.Target),
		Named:   stringsOf(item.Named),
		Body:    item.Body,
	})
}

// recorder is a store that claims every key, and records the claim.
type recorder struct {
	claim *idempotencykeys.ClaimParams
}

func (r *recorder) Claim(_ context.Context, params idempotencykeys.ClaimParams) (idempotencykeys.ClaimResult, error) {
	r.claim = &params

	return idempotencykeys.ClaimResult{Response: nil, State: idempotencykeys.ClaimClaimed, Fingerprint: ""}, nil
}

func (*recorder) Complete(context.Context, string, string, idempotencykeys.StoredResponse) (bool, error) {
	return true, nil
}

func (*recorder) Release(context.Context, string, string) (bool, error) {
	return true, nil
}

// request writes the case out as an HTTP/1.1 request, with a Host header (unless it has one) and a Content-Length.
func request(item input) []byte {
	var raw bytes.Buffer

	raw.Write(item.Method)
	raw.WriteString(" ")
	raw.Write(item.Target)
	raw.WriteString(" HTTP/1.1\r\n")

	hasHost := false

	for _, pair := range item.Headers {
		if http.CanonicalHeaderKey(string(pair[0])) == "Host" {
			hasHost = true
		}

		raw.Write(pair[0])
		raw.WriteString(": ")
		raw.Write(pair[1])
		raw.WriteString("\r\n")
	}

	if !hasHost {
		raw.WriteString("Host: interop\r\n")
	}

	raw.WriteString("Content-Length: " + strconv.Itoa(len(item.Body)) + "\r\n\r\n")
	raw.Write(item.Body)

	return raw.Bytes()
}

func handle(item input) (output, error) {
	parsed, err := http.ReadRequest(bufio.NewReader(bytes.NewReader(request(item))))
	if err != nil {
		return output{Outcome: "parser-rejected"}, nil //nolint:exhaustruct_v5,nilerr // The parser's refusal is the result
	}

	store := &recorder{claim: nil}
	outcome := ""

	keys, err := idempotencykeys.New(
		store,
		func(err error, _ string) { outcome = "reported: " + err.Error() },
		idempotencykeys.WithFingerprintHeaders(stringsOf(item.Named)...),
		idempotencykeys.WithProblem(func(_ http.ResponseWriter, _ *http.Request, kind idempotencykeys.ProblemKind) {
			outcome = string(kind)
		}),
		idempotencykeys.WithErrorHandler(func(_ http.ResponseWriter, _ *http.Request, err error) {
			if optionErr := new(idempotencykeys.OptionError); errors.As(err, &optionErr) {
				outcome = "option-error"
			} else {
				outcome = "error: " + err.Error()
			}
		}),
	)
	if err != nil {
		return output{}, fmt.Errorf("idempotency keys: %w", err)
	}

	operation := ""
	if item.Operation != nil {
		operation = string(*item.Operation)
	}

	keys.Handle(httptest.NewRecorder(), parsed, idempotencykeys.HandleOptions{
		Scope:     string(item.Scope),
		Operation: operation,
		Required:  false,
	}, http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		if store.claim == nil {
			outcome = "no-key"
		}

		writer.WriteHeader(http.StatusNoContent)
	}))

	if store.claim != nil {
		return output{ //nolint:exhaustruct_v5 // A claim has no key or target
			Identity:    store.claim.Identity,
			Fingerprint: store.claim.Fingerprint,
			Outcome:     "claimed",
		}, nil
	}

	return output{Outcome: outcome}, nil //nolint:exhaustruct_v5 // Only the outcome
}
