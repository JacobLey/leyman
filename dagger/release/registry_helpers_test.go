package release_test

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/JacobLey/leyman/dagger/release"
)

// reply is how the fake registry answers a request.
type reply struct {
	status int
	body   string
}

// A status that makes the fake registry drop the connection without answering, so the client's request fails.
const dropped = -1

// fakeRegistry answers each request by its URI as sent (the path still escaped), with 404 for any it has no reply for,
// and records the URIs requested, in order.
type fakeRegistry struct {
	mutex     sync.Mutex
	requested []string
	replies   map[string]reply
}

func (f *fakeRegistry) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	f.mutex.Lock()
	f.requested = append(f.requested, request.RequestURI)
	f.mutex.Unlock()

	answer, ok := f.replies[request.RequestURI]
	if !ok {
		answer = reply{status: http.StatusNotFound, body: `{"error":"Not found"}`}
	}

	if answer.status == dropped {
		hijacker, _ := writer.(http.Hijacker)

		conn, _, err := hijacker.Hijack()
		if err == nil {
			_ = conn.Close()
		}

		return
	}

	writer.WriteHeader(answer.status)
	_, _ = writer.Write([]byte(answer.body))
}

// requests returns the URIs requested so far, in order.
func (f *fakeRegistry) requests() []string {
	f.mutex.Lock()
	defer f.mutex.Unlock()

	return slices.Clone(f.requested)
}

// newRegistry serves the replies, by request URI, from a registry that only lives as long as the test.
func newRegistry(t *testing.T, replies map[string]reply) (release.Registry, *fakeRegistry) {
	t.Helper()

	fake := &fakeRegistry{mutex: sync.Mutex{}, requested: nil, replies: replies}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)

	return release.Registry{URL: server.URL, Client: server.Client()}, fake
}

// expectError fails the test unless err's message is want, or with a trailing `…` starts with what precedes it.
func expectError(t *testing.T, err error, want string) {
	t.Helper()

	if err == nil {
		t.Fatalf("got no error, expected %q", want)
	}

	if prefix, ok := strings.CutSuffix(want, "…"); ok {
		if !strings.HasPrefix(err.Error(), prefix) {
			t.Fatalf("got %q, expected it to start with %q", err, prefix)
		}

		return
	}

	if err.Error() != want {
		t.Fatalf("got %q, expected %q", err, want)
	}
}

// expectRequests fails the test unless the registry was asked for exactly these URIs, in this order.
func expectRequests(t *testing.T, fake *fakeRegistry, want ...string) {
	t.Helper()

	if got := fake.requests(); !slices.Equal(got, want) {
		t.Fatalf("requested %q, expected %q", got, want)
	}
}
