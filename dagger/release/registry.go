package release

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
)

// Registry is an npm registry, read through its public documents.
type Registry struct {
	// Base URL, without a trailing slash
	URL string
	// Client that sends its requests
	Client *http.Client
}

// NPM is the public npm registry, which the workspace's packages are published to, read with Go's default client.
func NPM() Registry {
	return Registry{URL: "https://registry.npmjs.org", Client: http.DefaultClient}
}

// VersionExists reports whether the registry has the package's version. A version it doesn't serve but once published
// (and since unpublished, by anyone who held the name) is an error: npm never accepts a version number twice, so the
// package needs another one.
func (r Registry) VersionExists(ctx context.Context, name, version string) (bool, error) {
	res, err := r.get(ctx, name, version)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()

	switch res.StatusCode {
	case http.StatusOK:
		return true, nil
	case http.StatusNotFound:
		return false, r.CheckNeverPublished(ctx, name, version)
	default:
		return false, fmt.Errorf("checking %s@%s on npm: %s", name, version, res.Status)
	}
}

// CheckNeverPublished fails for a version the registry has published before, unpublished or not: such a version "can
// never be reused" (https://docs.npmjs.com/cli/v11/commands/npm-unpublish). The package document's `time` keeps a
// timestamp for every version ever published, unpublished ones included, while the version documents 404 for those.
func (r Registry) CheckNeverPublished(ctx context.Context, name, version string) error {
	res, err := r.get(ctx, name, "")
	if err != nil {
		return err
	}
	defer res.Body.Close()

	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		// The name was never published
		return nil
	default:
		return fmt.Errorf("checking %s's past versions on npm: %s", name, res.Status)
	}

	var doc struct {
		// Strings, except `unpublished`, an object
		Time map[string]json.RawMessage `json:"time"`
	}
	if err := json.NewDecoder(res.Body).Decode(&doc); err != nil {
		return fmt.Errorf("parsing %s's past versions on npm: %w", name, err)
	}

	if _, ok := doc.Time[version]; ok {
		return fmt.Errorf(
			"%s@%s was published to npm before and since unpublished, and npm never accepts a version twice: give it another version",
			name, version,
		)
	}

	return nil
}

// DistTag returns the dist-tag to publish a package's version under. Empty means npm's default, `latest`.
func (r Registry) DistTag(ctx context.Context, name, version string) (string, error) {
	res, err := r.get(ctx, name, "latest")
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	switch res.StatusCode {
	case http.StatusOK:
		var latest struct {
			Version string `json:"version"`
		}
		if err := json.NewDecoder(res.Body).Decode(&latest); err != nil {
			return "", fmt.Errorf("parsing latest %s on npm: %w", name, err)
		}

		return distTagFor(version, latest.Version)
	case http.StatusNotFound:
		// Never published, so nothing to keep `latest` on
		return "", nil
	default:
		return "", fmt.Errorf("checking latest %s on npm: %s", name, res.Status)
	}
}

// Fetches a document from the registry: a version or dist-tag of the package, or with `document` empty the package
// document itself. The caller closes the body.
func (r Registry) get(ctx context.Context, name string, document string) (*http.Response, error) {
	address := r.URL + "/" + url.PathEscape(name)
	if document != "" {
		address += "/" + document
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, fmt.Errorf("requesting %s@%s from npm: %w", name, document, err)
	}

	res, err := r.Client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("requesting %s@%s from npm: %w", name, document, err)
	}

	return res, nil
}

// Empty for a version at or above `latest`, otherwise the dist-tag of its release line: `release-<major>`, or
// `release-0.<minor>` below 1.0, where each minor is its own line. Prerelease suffixes are not compared.
func distTagFor(version string, latest string) (string, error) {
	var current, newest [3]int
	if _, err := fmt.Sscanf(version, "%d.%d.%d", &current[0], &current[1], &current[2]); err != nil {
		return "", fmt.Errorf("parsing version %q: %w", version, err)
	}

	if _, err := fmt.Sscanf(latest, "%d.%d.%d", &newest[0], &newest[1], &newest[2]); err != nil {
		return "", fmt.Errorf("parsing version %q: %w", latest, err)
	}

	if slices.Compare(current[:], newest[:]) >= 0 {
		return "", nil
	}

	if current[0] == 0 {
		return fmt.Sprintf("release-0.%d", current[1]), nil
	}

	return fmt.Sprintf("release-%d", current[0]), nil
}
