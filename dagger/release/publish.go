package release

import (
	"context"
	"fmt"
	"strings"
)

// What npm prints when refusing a version the registry already has, whatever the tarball holds.
const alreadyPublishedMessage = "You cannot publish over the previously published versions"

// PublishOne publishes the i-th of the packages given to Publish under the dist-tag (empty for npm's default).
type PublishOne func(ctx context.Context, i int, pkg Package, distTag string) error

// Publish publishes packages one at a time, in the order given, each under the dist-tag the registry gives it (see
// Registry.DistTag), and returns a line per package: `published <name>@<version>`, `already published
// <name>@<version>` when npm refuses the version because it already has it, or `failed <name>@<version>: <error>` for
// the first one that fails otherwise, after which nothing more is attempted. A failed dist-tag lookup is that package's
// failure.
//
// stderr returns what a failed publish printed to its standard error, which holds npm's reason for refusing a version.
//
// The registry's version documents lag behind a publish by minutes, so the check for what to publish can miss a
// version a run just before this one published. npm's refusal to publish over it is the authoritative answer: that
// version is done, and the run that published it tagged it, so it is reported apart from `published` and the packages
// after it still publish.
func Publish(
	ctx context.Context,
	registry Registry,
	pkgs []Package,
	publish PublishOne,
	stderr func(error) string,
) string {
	results := []string{}

	for i, pkg := range pkgs {
		distTag, err := registry.DistTag(ctx, pkg.Name, pkg.Version)
		if err == nil {
			err = publish(ctx, i, pkg, distTag)
		}

		if err != nil && strings.Contains(stderr(err), alreadyPublishedMessage) {
			results = append(results, fmt.Sprintf("already published %s@%s", pkg.Name, pkg.Version))

			continue
		}

		if err != nil {
			// On one line, so it can't be mistaken for another package's result
			results = append(results, fmt.Sprintf("failed %s@%s: %s", pkg.Name, pkg.Version, strings.Join(strings.Fields(err.Error()), " ")))

			break
		}

		results = append(results, fmt.Sprintf("published %s@%s", pkg.Name, pkg.Version))
	}

	return strings.Join(results, "\n")
}
