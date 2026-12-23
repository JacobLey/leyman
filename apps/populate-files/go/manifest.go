package populatefiles

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path/filepath"
	"slices"
	"unicode/utf16"

	generatedsignature "github.com/JacobLey/leyman/tools/generated-signature/go"
)

// A lookup is a manifest, with its entries by absolute path.
type lookup struct {
	entries map[string]generatedsignature.ManifestEntry
	// listedAs is the path each entry is listed by, by absolute path.
	listedAs map[string]string
	path     string
	// raw is its content, or nil when it doesn't exist.
	raw []byte
}

func (manifest *lookup) found(path string) bool {
	_, ok := manifest.entries[path]

	return ok
}

// loadManifest reads a manifest's entries, with its paths resolved against its directory: none when it doesn't exist.
// Paths are kept exactly as listed, with no Unicode normalization. Two listed paths that resolve to the same file (like
// a.json and ./a.json) fail with ErrManifest rather than one silently winning: PopulateFiles never writes them, so the
// manifest was edited by hand.
func loadManifest(manifestPath string) (*lookup, error) {
	raw, err := readIfExists(manifestPath)
	if err != nil {
		return nil, err
	}

	entries := map[string]generatedsignature.ManifestEntry{}
	listedAs := map[string]string{}

	if raw != nil {
		manifest, err := generatedsignature.ParseManifest(raw)
		if err != nil {
			return nil, fmt.Errorf("reading %s: %w", manifestPath, err)
		}

		// Sorted, so the error names the same pair whatever order the manifest holds them in
		for _, relative := range sortPaths(slices.Collect(maps.Keys(manifest.Files))) {
			path := resolve(filepath.Dir(manifestPath), filepath.FromSlash(relative))
			if other, ok := listedAs[path]; ok {
				return nil, fmt.Errorf(
					"reading %s: %w: lists %s and %s, which are the same file",
					manifestPath, generatedsignature.ErrManifest, other, relative,
				)
			}

			listedAs[path] = relative
			entries[path] = manifest.Files[relative]
		}
	}

	return &lookup{entries: entries, listedAs: listedAs, path: manifestPath, raw: raw}, nil
}

// realPath is a path without symbolic links, or empty when it doesn't exist.
func realPath(path string) (string, error) {
	resolved, err := filepath.EvalSymlinks(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}

	if err != nil {
		return "", fmt.Errorf("resolving %s: %w", path, err)
	}

	return resolved, nil
}

// isInside is whether a path is a directory, or in it, by name.
func isInside(path, directory string) bool {
	return filepath.IsLocal(relativeTo(directory, path))
}

// checkCleanable fails with ErrManifest when a listed file that cleaning would remove is outside of the manifest's
// directory and the target directory, by its path or through a link to a directory. A manifest is a file that a merge
// or a pull request can change, so it can't be what allows removing any file the user can write. Whether the file
// exists makes no difference, so the same manifest fails on every machine.
func (manifest *lookup) checkCleanable(path, targetDir string) error {
	parent, err := realPath(filepath.Dir(path))
	if err != nil {
		return err
	}

	isListedInside := false
	// A file in a directory that doesn't exist leads nowhere
	isReallyInside := parent == ""

	for _, directory := range []string{filepath.Dir(manifest.path), targetDir} {
		isListedInside = isListedInside || isInside(path, directory)

		resolved, err := realPath(directory)
		if err != nil {
			return err
		}

		isReallyInside = isReallyInside || resolved != "" && isInside(parent, resolved)
	}

	if isListedInside && isReallyInside {
		return nil
	}

	return fmt.Errorf(
		"reading %s: %w: lists %s, which `clean` would remove, though it is outside of both the manifest's directory "+
			"and `targetDir`. Remove the entry, and the file too if it was generated",
		manifest.path, generatedsignature.ErrManifest, manifest.listedAs[path],
	)
}

// sortedPaths are a manifest's paths, sorted by comparePaths.
func (manifest *lookup) sortedPaths() []string {
	return sortPaths(slices.Collect(maps.Keys(manifest.entries)))
}

// comparePaths compares paths by UTF-16 code unit, with / separators on every platform: the order a manifest lists
// them in (as JavaScript compares strings, and RFC 8785 sorts keys:
// https://www.rfc-editor.org/rfc/rfc8785#section-3.2.3), which for UTF-8 differs from byte order once a path holds
// characters beyond U+FFFF.
func comparePaths(a, b string) int {
	return slices.Compare(utf16.Encode([]rune(filepath.ToSlash(a))), utf16.Encode([]rune(filepath.ToSlash(b))))
}

// sortPaths sorts paths in place by comparePaths, and returns them.
func sortPaths(paths []string) []string {
	slices.SortFunc(paths, comparePaths)

	return paths
}

// entryFor is the manifest entry of a file: its inline signature, or else the hash of its content.
func entryFor(file normalized) generatedsignature.ManifestEntry {
	if file.signed {
		return generatedsignature.ManifestEntry{Inputs: file.inputs, Hash: "", Inline: true}
	}

	return generatedsignature.ManifestEntry{
		Inputs: file.inputs,
		Hash:   generatedsignature.ContentHash(file.content),
		Inline: false,
	}
}

// assertOwnedByManifest fails unless an existing file is listed in the manifest, and unchanged since.
func assertOwnedByManifest(
	path string, existing []byte, entries map[string]generatedsignature.ManifestEntry, listed bool,
) error {
	if !listed {
		return &OwnershipError{Err: nil, Path: path, Reason: OwnershipNotOwned, Detail: "not listed in the manifest"}
	}

	if generatedsignature.VerifyManifestEntry(existing, entries[path]).Status != generatedsignature.StatusValid {
		return &OwnershipError{Err: nil, Path: path, Reason: OwnershipEdited, Detail: ""}
	}

	return nil
}

// relativeTo is a path relative to a directory, or the path itself when it has none (on another Windows volume).
func relativeTo(dir, path string) string {
	if relative, err := filepath.Rel(dir, path); err == nil {
		return relative
	}

	return path
}

// plan decides whether the manifest is written with entries, with paths relative to its directory.
func (manifest *lookup) plan(entries map[string]generatedsignature.ManifestEntry) plan {
	files := make(map[string]generatedsignature.ManifestEntry, len(entries))
	for path, entry := range entries {
		files[filepath.ToSlash(relativeTo(filepath.Dir(manifest.path), path))] = entry
	}

	content := []byte(generatedsignature.SerializeManifest(files))

	switch {
	case manifest.raw == nil:
		return plan{content: content, result: Result{Path: manifest.path, Reason: ReasonFileNotExist, Updated: true}}
	case isSame(manifest.raw, content, content):
		return plan{content: nil, result: Result{Path: manifest.path, Reason: "", Updated: false}}
	default:
		return plan{content: content, result: Result{Path: manifest.path, Reason: ReasonContentChanged, Updated: true}}
	}
}
