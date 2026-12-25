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
	// entries are the different entries of each file: one, or two when the sides of a merge conflict in the manifest both
	// list the file, but not the same.
	entries map[string][]generatedsignature.ManifestEntry
	// listings is how many sides list each file.
	listings map[string]int
	// listedAs is the path each entry is listed by, by absolute path.
	listedAs map[string]string
	path     string
	// sides is 2 with merge conflicts, and otherwise 1.
	sides int
	// raw is its content, or nil when it doesn't exist.
	raw []byte
}

// add lists the entries of a side of the manifest, by paths resolved against its directory.
func (manifest *lookup) add(files map[string]generatedsignature.ManifestEntry) error {
	side := make(map[string]string, len(files))

	// Sorted, so the error names the same pair whatever order the manifest holds them in
	for _, relative := range sortPaths(slices.Collect(maps.Keys(files))) {
		path := resolve(filepath.Dir(manifest.path), filepath.FromSlash(relative))
		if other, ok := side[path]; ok {
			return fmt.Errorf(
				"reading %s: %w: lists %s and %s, which are the same file",
				manifest.path, generatedsignature.ErrManifest, other, relative,
			)
		}

		side[path] = relative
		manifest.listings[path]++

		if _, ok := manifest.listedAs[path]; !ok {
			manifest.listedAs[path] = relative
		}

		entry := files[relative]
		if !slices.ContainsFunc(manifest.entries[path], func(other generatedsignature.ManifestEntry) bool {
			return isSameEntry(entry, other)
		}) {
			manifest.entries[path] = append(manifest.entries[path], entry)
		}
	}

	return nil
}

func isSameEntry(a, b generatedsignature.ManifestEntry) bool {
	return a.Hash == b.Hash && a.Inline == b.Inline && (a.Inputs == nil) == (b.Inputs == nil) &&
		maps.Equal(a.Inputs, b.Inputs)
}

// loadManifest reads a manifest's entries, with its paths resolved against its directory: none when it doesn't exist.
// Paths are kept exactly as listed, with no Unicode normalization. Two listed paths that resolve to the same file (like
// a.json and ./a.json) fail with ErrManifest rather than one silently winning: PopulateFiles never writes them, so the
// manifest was edited by hand. A manifest with merge conflicts lists what either side does.
func loadManifest(manifestPath string) (*lookup, error) {
	raw, err := readIfExists(manifestPath)
	if err != nil {
		return nil, err
	}

	manifest := &lookup{
		entries:  map[string][]generatedsignature.ManifestEntry{},
		listings: map[string]int{},
		listedAs: map[string]string{},
		path:     manifestPath,
		sides:    1,
		raw:      raw,
	}

	if raw == nil {
		return manifest, nil
	}

	sides, err := generatedsignature.ParseManifestSides(raw)
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", manifestPath, err)
	}

	manifest.sides = len(sides)

	for _, side := range sides {
		if err := manifest.add(side.Files); err != nil {
			return nil, err
		}
	}

	return manifest, nil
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

// hasDifferentHashes is whether the sides of a merge conflict list a file with different hashes. It then holds what Git
// made of the two versions, which may match neither hash. It is generated on both sides, so it is the generator's to
// write again.
//
// Git can also put an unchanged entry in the conflict of the one beside it. An edit made by hand to that file can't be
// told apart, and is overwritten too.
func hasDifferentHashes(entries []generatedsignature.ManifestEntry) bool {
	return len(entries) > 1 && !entries[0].Inline && !entries[1].Inline && entries[0].Hash != entries[1].Hash
}

// matching is the index of the first entry that an existing file matches, or -1.
func matching(existing []byte, entries []generatedsignature.ManifestEntry) int {
	return slices.IndexFunc(entries, func(entry generatedsignature.ManifestEntry) bool {
		return generatedsignature.VerifyManifestEntry(existing, entry).Status == generatedsignature.StatusValid
	})
}

// assertOwnedByManifest fails unless an existing file has entries in the manifest, and is unchanged since.
func assertOwnedByManifest(path string, existing []byte, entries []generatedsignature.ManifestEntry) error {
	if entries == nil {
		return &OwnershipError{Err: nil, Path: path, Reason: OwnershipNotOwned, Detail: "not listed in the manifest"}
	}

	if !hasDifferentHashes(entries) && matching(existing, entries) < 0 {
		return &OwnershipError{Err: nil, Path: path, Reason: OwnershipEdited, Detail: ""}
	}

	return nil
}

// isConflicted is whether a side of a merge conflict lists a file differently than the other, or only one side lists it.
func (manifest *lookup) isConflicted(path string) bool {
	return len(manifest.entries[path]) > 1 || manifest.listings[path] < manifest.sides
}

// mergeEntries is the entry to keep for a file that the sides of a merge conflict don't list the same, when a call
// writes another file, or false if the file is gone.
//
// It has no inputs, since Git may have mixed those of both sides: a generator that compares them then sees that the file
// is out of date. A file listed with different hashes is recorded as it is now, so that the call that writes it again
// doesn't take it for edited. Any other file that was edited is still refused.
func mergeEntries(
	path string, entries []generatedsignature.ManifestEntry,
) (generatedsignature.ManifestEntry, bool, error) {
	existing, err := readIfExists(path)
	if err != nil || existing == nil {
		return generatedsignature.ManifestEntry{}, false, err
	}

	merged := entries[0]

	if index := matching(existing, entries); index >= 0 {
		merged = entries[index]
	} else if hasDifferentHashes(entries) {
		merged.Hash = generatedsignature.ContentHash(existing)
	}

	merged.Inputs = nil

	return merged, true, nil
}

// replaceEntry is the manifest's entries with one file's replaced, to keep those of files written by other calls. Only
// entries in a merge conflict change (see mergeEntries).
func (manifest *lookup) replaceEntry(
	path string, entry generatedsignature.ManifestEntry,
) (map[string]generatedsignature.ManifestEntry, error) {
	replaced := make(map[string]generatedsignature.ManifestEntry, len(manifest.entries)+1)

	for _, other := range manifest.sortedPaths() {
		entries := manifest.entries[other]
		if other == path || !manifest.isConflicted(other) {
			replaced[other] = entries[0]

			continue
		}

		merged, ok, err := mergeEntries(other, entries)
		if err != nil {
			return nil, err
		}

		if ok {
			replaced[other] = merged
		}
	}

	replaced[path] = entry

	return replaced, nil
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
