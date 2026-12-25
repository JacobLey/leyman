package generatedsignature

import (
	"errors"
	"fmt"
	"slices"
	"strings"
)

// ParseSections lists the manual sections of a text, in order, or fails with ErrMalformed.
func ParseSections(text string) ([]ManualSection, error) {
	scanned, err := scanSections(text)
	if err != nil {
		return nil, err
	}

	sections := make([]ManualSection, len(scanned))
	for i, section := range scanned {
		sections[i] = section.ManualSection
	}

	return sections, nil
}

// A MergeResult is generated text with the bodies of an existing file's manual sections.
type MergeResult struct {
	Text string
	// Orphans are the ids of the existing file's manual sections that the generated text no longer has, and that
	// weren't blank, in order.
	Orphans []string
	// Conflicts are the ids of the manual sections that differ between the two sides of a merge conflict in the
	// existing file, in the generated text's order. Text has their generated body, as taking either side would lose
	// the edits of the other: writing it loses both.
	Conflicts []string
}

// sectionBodies are the different bodies of a manual section: more than one when the sides of a merge conflict differ,
// or one side has the section twice.
type sectionBodies struct {
	id     string
	bodies []string
}

// readBodies reads the bodies of a file's manual sections, on each side of its merge conflicts, in order.
func readBodies(text string) ([]*sectionBodies, map[string]*sectionBodies, error) {
	ordered := []*sectionBodies{}
	byID := map[string]*sectionBodies{}

	// Conflict markers in a file that verifies were generated, or typed in its sections
	conflictLine, sides := 0, []string(nil)
	if checkSignature(text).Status != StatusValid {
		conflictLine, sides = splitConflicts(text)
	}

	isConflicted := sides != nil
	if !isConflicted {
		sides = []string{text}
	}

	for _, side := range sides {
		// A section that one side moved can merge cleanly in one place, and conflict in the other
		sections, err := scan(scanner{open: nil, text: side, sections: nil, canRepeat: isConflicted})
		if err != nil {
			return nil, nil, sideError(conflictLine, err)
		}

		for _, section := range sections {
			known := byID[section.ID]
			if known == nil {
				known = &sectionBodies{id: section.ID, bodies: nil}
				byID[section.ID] = known
				ordered = append(ordered, known)
			}

			if !slices.Contains(known.bodies, section.Body) {
				known.bodies = append(known.bodies, section.Body)
			}
		}
	}

	return ordered, byID, nil
}

// sideError is the error of reading a side of the merge conflict at a line, or, when the line is 0, of a text without
// one. The line of a side's own error would only mislead.
func sideError(line int, err error) error {
	var malformed *MalformedError
	if line == 0 || !errors.As(err, &malformed) {
		return err
	}

	return &MalformedError{
		Reason: ReasonMergeConflict,
		Line:   line,
		Detail: fmt.Sprintf("one side has malformed sections (%s)", malformed.Reason),
	}
}

// MergeSections gives each manual section of a generated text the body of the existing file's section with the same
// id, keeping the generated body when the existing file has none. Either text being malformed fails with ErrMalformed.
//
// The existing file may have merge conflicts, as Git leaves them. Those outside of sections don't matter, since that
// text is generated again. A section is kept if both sides have the same body, or only one side has the section.
// Markers in a file that verifies aren't conflicts, but part of it.
func MergeSections(generated, existing string) (MergeResult, error) {
	existingSections, existingByID, err := readBodies(existing)
	if err != nil {
		return MergeResult{}, err
	}

	generatedSections, err := scanSections(generated)
	if err != nil {
		return MergeResult{}, err
	}

	conflicts := []string{}
	generatedIDs := make(map[string]bool, len(generatedSections))

	text := replaceBodies(generated, generatedSections, func(section scannedSection) string {
		generatedIDs[section.ID] = true

		known := existingByID[section.ID]
		if known == nil {
			return section.Body
		}

		if len(known.bodies) > 1 {
			conflicts = append(conflicts, section.ID)

			return section.Body
		}

		return known.bodies[0]
	})

	orphans := []string{}

	for _, section := range existingSections {
		isEdited := slices.ContainsFunc(section.bodies, func(body string) bool { return !isBlank(body) })
		if !generatedIDs[section.id] && isEdited {
			orphans = append(orphans, section.id)
		}
	}

	return MergeResult{Text: text, Orphans: orphans, Conflicts: conflicts}, nil
}

// ManualSectionOptions describe a manual section to render.
type ManualSectionOptions struct {
	CommentOptions

	// ID is its id: letters, digits, "_", "." and "-".
	ID string
	// Body is its initial content, which may end with a line break.
	Body string
	// Indent prefixes each line that isn't blank, markers included.
	Indent string
}

// RenderManualSection renders the marker lines of a manual section around its body, without a final line break, or
// fails with ErrSectionID or a comment style error.
func RenderManualSection(options ManualSectionOptions) (string, error) {
	if !idPattern.MatchString(options.ID) {
		return "", &SectionIDError{ID: options.ID}
	}

	style, err := options.resolve()
	if err != nil {
		return "", err
	}

	lines := []string{style.render("@manual-start " + options.ID)}
	if options.Body != "" {
		lines = append(lines, strings.Split(strings.TrimSuffix(options.Body, "\n"), "\n")...)
	}

	lines = append(lines, style.render("@manual-end "+options.ID))

	for i, line := range lines {
		if !isBlank(line) {
			lines[i] = options.Indent + line
		}
	}

	return strings.Join(lines, "\n"), nil
}
