package generatedsignature

import (
	"regexp"
	"strings"
)

// conflictMarker is 7 characters, or more when a file was also renamed on both sides, or has a conflict-marker-size
// attribute: https://git-scm.com/docs/gitattributes#_conflict_marker_size
var conflictMarker = regexp.MustCompile(`^(<{7,}|={7,}|>{7,}|\|{7,})(?:[\t\n\r ]|$)`)

// conflict is a complete conflict, as Git leaves one in a file: ours, the common ancestor with the diff3 and zdiff3
// styles, and theirs. While it is read, the parts still to come are -1. Everything but line, and size (of its markers), is an offset into
// the text.
//
// https://git-scm.com/docs/git-merge#_how_conflicts_are_presented
type conflict struct {
	line                   int
	size                   int
	start, end             int
	oursStart, oursEnd     int
	theirsStart, theirsEnd int
}

// markerOf is the conflict marker that a line starts with, or empty. In an open conflict, one longer than its own is
// not a marker.
func markerOf(line string, open *conflict) string {
	match := conflictMarker.FindStringSubmatch(line)
	if match == nil || open != nil && len(match[1]) > open.size {
		return ""
	}

	return match[1]
}

// separate ends ours at a marker line, unless one before it did, and starts theirs after the first that isn't of the
// common ancestor.
func (open *conflict) separate(startsTheirs bool, lineStart, lineEnd int) {
	if open.oursEnd == -1 {
		open.oursEnd = lineStart
	}

	if startsTheirs && open.theirsStart == -1 {
		open.theirsStart = lineEnd
	}
}

// findConflicts finds the complete conflicts in a text of whole lines, in order. A marker that isn't part of one is
// text like any other. So is one of another size than its conflict's: Git nests longer ones in an ancestor that has
// conflicts itself.
func findConflicts(text string) []conflict {
	var (
		conflicts []conflict
		open      *conflict
	)

	line, lineStart := 0, 0

	for content := range strings.Lines(text) {
		line++

		lineEnd := lineStart + len(content)
		marker := markerOf(content, open)

		switch {
		case marker == "":
		case marker[0] == '<':
			// One that is still open was never a conflict
			open = &conflict{
				line: line, size: len(marker), start: lineStart, end: -1, oursStart: lineEnd, oursEnd: -1, theirsStart: -1,
				theirsEnd: -1,
			}
		case open == nil || len(marker) != open.size:
		case marker[0] == '>' && open.theirsStart != -1:
			open.theirsEnd, open.end = lineStart, lineEnd
			conflicts = append(conflicts, *open)
			open = nil
		case marker[0] != '>':
			open.separate(marker[0] == '=', lineStart, lineEnd)
		}

		lineStart = lineEnd
	}

	return conflicts
}

// findConflict is the line, from 1, where the first merge conflict of a text of whole lines starts, or false.
func findConflict(text string) (int, bool) {
	conflicts := findConflicts(text)
	if conflicts == nil {
		return 0, false
	}

	return conflicts[0].line, true
}

// splitConflicts splits a text with merge conflicts into its two sides, ours first, with the line of the first conflict,
// from 1. Each side has its own version of every conflict, and both have what merged cleanly. Without a conflict there
// are no sides.
func splitConflicts(text string) (int, []string) {
	conflicts := findConflicts(text)
	if conflicts == nil {
		return 0, nil
	}

	var ours, theirs strings.Builder

	last := 0

	for _, found := range conflicts {
		ours.WriteString(text[last:found.start] + text[found.oursStart:found.oursEnd])
		theirs.WriteString(text[last:found.start] + text[found.theirsStart:found.theirsEnd])

		last = found.end
	}

	return conflicts[0].line, []string{ours.String() + text[last:], theirs.String() + text[last:]}
}
