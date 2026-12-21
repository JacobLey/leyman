package release_test

import (
	"net/http"
	"testing"

	"github.com/JacobLey/leyman/dagger/release"
)

func TestNPMIsThePublicRegistryWithTheDefaultClient(t *testing.T) {
	t.Parallel()

	if npm := release.NPM(); npm.URL != "https://registry.npmjs.org" || npm.Client != http.DefaultClient {
		t.Fatalf("got %+v", npm)
	}
}

//nolint:funlen // One table of cases
func TestDistTag(t *testing.T) {
	t.Parallel()

	latest := func(version string) map[string]reply {
		return map[string]reply{"/pkg/latest": {status: http.StatusOK, body: `{"name":"pkg","version":"` + version + `"}`}}
	}

	for _, test := range []struct {
		name, version string
		replies       map[string]reply
		tag, err      string
	}{
		{name: "at latest", version: "1.2.3", replies: latest("1.2.3"), tag: "", err: ""},
		{name: "above latest", version: "1.3.0", replies: latest("1.2.3"), tag: "", err: ""},
		{name: "a major above latest", version: "2.0.0", replies: latest("1.9.9"), tag: "", err: ""},
		{name: "an older major", version: "1.9.9", replies: latest("2.0.0"), tag: "release-1", err: ""},
		{name: "an older minor of the same major", version: "2.0.1", replies: latest("2.1.0"), tag: "release-2", err: ""},
		{name: "an older patch of the same minor", version: "2.1.0", replies: latest("2.1.1"), tag: "release-2", err: ""},
		{name: "below 1.0, each minor its own line", version: "0.3.4", replies: latest("0.4.0"), tag: "release-0.3", err: ""},
		{name: "below 1.0 when latest is above", version: "0.9.0", replies: latest("1.0.0"), tag: "release-0.9", err: ""},
		{name: "a prerelease suffix isn't compared", version: "1.2.3-beta.1", replies: latest("1.2.3"), tag: "", err: ""},
		{name: "a prerelease below latest", version: "1.2.2-rc.0", replies: latest("1.2.3"), tag: "release-1", err: ""},
		{name: "a prerelease latest", version: "1.0.0", replies: latest("2.0.0-next.1"), tag: "release-1", err: ""},
		{name: "never published", version: "1.0.0", replies: map[string]reply{}, tag: "", err: ""},
		{
			name: "an unparsable version", version: "next", replies: latest("1.0.0"),
			tag: "", err: `parsing version "next": expected integer`,
		},
		{
			name: "a version with fewer than three parts", version: "1.2", replies: latest("1.0.0"),
			tag: "", err: `parsing version "1.2": unexpected EOF`,
		},
		{
			name: "an unparsable latest", version: "1.0.0", replies: latest("latest"),
			tag: "", err: `parsing version "latest": expected integer`,
		},
		{
			name: "latest without a version", version: "1.0.0",
			replies: map[string]reply{"/pkg/latest": {status: http.StatusOK, body: `{}`}},
			tag:     "", err: `parsing version "": EOF`,
		},
		{
			name: "an unparsable document", version: "1.0.0",
			replies: map[string]reply{"/pkg/latest": {status: http.StatusOK, body: `<html>`}},
			tag:     "", err: "parsing latest pkg on npm: invalid character '<' looking for beginning of value",
		},
		{
			name: "a registry error", version: "1.0.0",
			replies: map[string]reply{"/pkg/latest": {status: http.StatusInternalServerError, body: ""}},
			tag:     "", err: "checking latest pkg on npm: 500 Internal Server Error",
		},
		{
			name: "a failed request", version: "1.0.0",
			replies: map[string]reply{"/pkg/latest": {status: dropped, body: ""}},
			tag:     "", err: `requesting pkg@latest from npm: Get "http://…`,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			registry, fake := newRegistry(t, test.replies)

			tag, err := registry.DistTag(t.Context(), "pkg", test.version)
			if test.err != "" {
				expectError(t, err, test.err)
			} else if err != nil {
				t.Fatal(err)
			}

			if tag != test.tag {
				t.Fatalf("got %q, expected %q", tag, test.tag)
			}

			expectRequests(t, fake, "/pkg/latest")
		})
	}
}

func TestDistTagFailsForARegistryURLItCantRequest(t *testing.T) {
	t.Parallel()

	registry := release.Registry{URL: "http://registry .example", Client: http.DefaultClient}

	_, err := registry.DistTag(t.Context(), "pkg", "1.0.0")
	expectError(t, err, `requesting pkg@latest from npm: parse "http://registry .example/pkg/latest": invalid character " " in host name`)
}

//nolint:funlen // One table of cases
func TestVersionExists(t *testing.T) {
	t.Parallel()

	missing := reply{status: http.StatusNotFound, body: `"version not found: 1.0.0"`}

	for _, test := range []struct {
		name     string
		replies  map[string]reply
		exists   bool
		err      string
		requests []string
	}{
		{
			name:     "published",
			replies:  map[string]reply{"/pkg/1.0.0": {status: http.StatusOK, body: `{"version":"1.0.0"}`}},
			exists:   true,
			err:      "",
			requests: []string{"/pkg/1.0.0"},
		},
		{
			name:     "a package never published",
			replies:  map[string]reply{},
			exists:   false,
			err:      "",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name: "a version never published",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg":       {status: http.StatusOK, body: `{"time":{"created":"2026-01-01T00:00:00.000Z","0.9.0":"2026-01-01T00:00:00.000Z"}}`},
			},
			exists:   false,
			err:      "",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name: "a package document without times",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg":       {status: http.StatusOK, body: `{}`},
			},
			exists:   false,
			err:      "",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name: "a version published before and since unpublished",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg":       {status: http.StatusOK, body: `{"time":{"1.0.0":"2026-01-01T00:00:00.000Z"}}`},
			},
			exists:   false,
			err:      "pkg@1.0.0 was published to npm before and since unpublished, and npm never accepts a version twice: give it another version",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name: "a package unpublished whole, whose times hold an object",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg": {
					status: http.StatusOK,
					body:   `{"time":{"0.9.0":"2026-01-01T00:00:00.000Z","unpublished":{"time":"2026-02-01T00:00:00.000Z","versions":["0.9.0"]}}}`,
				},
			},
			exists:   false,
			err:      "",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name: "a version of a package unpublished whole",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg": {
					status: http.StatusOK,
					body:   `{"time":{"1.0.0":"2026-01-01T00:00:00.000Z","unpublished":{"time":"2026-02-01T00:00:00.000Z","versions":["1.0.0"]}}}`,
				},
			},
			exists:   false,
			err:      "pkg@1.0.0 was published to npm before and since unpublished, and npm never accepts a version twice: give it another version",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name:     "a registry error for the version",
			replies:  map[string]reply{"/pkg/1.0.0": {status: http.StatusTooManyRequests, body: ""}},
			exists:   false,
			err:      "checking pkg@1.0.0 on npm: 429 Too Many Requests",
			requests: []string{"/pkg/1.0.0"},
		},
		{
			name: "a registry error for the package",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg":       {status: http.StatusServiceUnavailable, body: ""},
			},
			exists:   false,
			err:      "checking pkg's past versions on npm: 503 Service Unavailable",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name: "an unparsable package document",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg":       {status: http.StatusOK, body: `{"time":`},
			},
			exists:   false,
			err:      "parsing pkg's past versions on npm: unexpected EOF",
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
		{
			name:     "a failed request for the version",
			replies:  map[string]reply{"/pkg/1.0.0": {status: dropped, body: ""}},
			exists:   false,
			err:      `requesting pkg@1.0.0 from npm: Get "http://…`,
			requests: []string{"/pkg/1.0.0"},
		},
		{
			name: "a failed request for the package",
			replies: map[string]reply{
				"/pkg/1.0.0": missing,
				"/pkg":       {status: dropped, body: ""},
			},
			exists:   false,
			err:      `requesting pkg@ from npm: Get "http://…`,
			requests: []string{"/pkg/1.0.0", "/pkg"},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			registry, fake := newRegistry(t, test.replies)

			exists, err := registry.VersionExists(t.Context(), "pkg", "1.0.0")
			if test.err != "" {
				expectError(t, err, test.err)
			} else if err != nil {
				t.Fatal(err)
			}

			if exists != test.exists {
				t.Fatalf("got %t, expected %t", exists, test.exists)
			}

			expectRequests(t, fake, test.requests...)
		})
	}
}

func TestRegistryEscapesAScopedName(t *testing.T) {
	t.Parallel()

	registry, fake := newRegistry(t, map[string]reply{
		"/@scope%2Fname/latest": {status: http.StatusOK, body: `{"version":"2.0.0"}`},
	})

	if _, err := registry.VersionExists(t.Context(), "@scope/name", "1.0.0"); err != nil {
		t.Fatal(err)
	}

	tag, err := registry.DistTag(t.Context(), "@scope/name", "1.0.0")
	if err != nil {
		t.Fatal(err)
	}

	if tag != "release-1" {
		t.Fatalf("got %q", tag)
	}

	expectRequests(t, fake, "/@scope%2Fname/1.0.0", "/@scope%2Fname", "/@scope%2Fname/latest")
}

func TestCheckNeverPublishedChecksOnlyThePackageDocument(t *testing.T) {
	t.Parallel()

	registry, fake := newRegistry(t, map[string]reply{
		"/pkg": {status: http.StatusOK, body: `{"time":{"1.0.0":"2026-01-01T00:00:00.000Z"}}`},
	})

	if err := registry.CheckNeverPublished(t.Context(), "pkg", "1.0.1"); err != nil {
		t.Fatal(err)
	}

	expectError(
		t,
		registry.CheckNeverPublished(t.Context(), "pkg", "1.0.0"),
		"pkg@1.0.0 was published to npm before and since unpublished, and npm never accepts a version twice: give it another version",
	)

	expectRequests(t, fake, "/pkg", "/pkg")
}
