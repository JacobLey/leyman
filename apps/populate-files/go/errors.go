package populatefiles

import (
	"errors"
	"fmt"
	"strings"
)

// Errors, each matched with errors.Is.
var (
	// ErrCheck is a call without Write that found files out of date, as a *CheckError.
	ErrCheck = errors.New("files not up to date")
	// ErrOwnership is an existing file that may not be overwritten or removed without Force, as an *OwnershipError.
	ErrOwnership = errors.New("file not owned")
	// ErrDuplicateFile is the same path populated twice in one call, or a file at the path of the Manifest.
	ErrDuplicateFile = errors.New("file is populated more than once")
	// ErrInvalidOptions is options that don't fit together, such as Clean without a Manifest.
	ErrInvalidOptions = errors.New("invalid options")
)

// A Reason is why a file is (or would be) written or removed.
type Reason string

// Reasons a file is updated.
const (
	// ReasonContentChanged is an existing file whose content differs.
	ReasonContentChanged Reason = "content-changed"
	// ReasonFileNotExist is a file that doesn't exist yet.
	ReasonFileNotExist Reason = "file-not-exist"
	// ReasonStaleFile is a file in the target directory, or the manifest, that is no longer generated.
	ReasonStaleFile Reason = "stale-file"
)

// An OwnershipReason is why an existing file isn't owned by the generator.
type OwnershipReason string

// Reasons a file isn't owned.
const (
	// OwnershipConflictedSection is a signed file with a merge conflict whose sides have different manual sections with
	// the same id, or sections that can't be read.
	OwnershipConflictedSection OwnershipReason = "conflicted-section"
	// OwnershipEdited is a file edited since it was generated (outside its manual sections, when signed).
	OwnershipEdited OwnershipReason = "edited"
	// OwnershipMalformed is a signed file whose signature or manual sections can't be read.
	OwnershipMalformed OwnershipReason = "malformed"
	// OwnershipNotOwned is a file that isn't signed, or isn't listed in the manifest.
	OwnershipNotOwned OwnershipReason = "not-owned"
	// OwnershipOrphanedSection is a signed file with manual sections, not blank, that the new content doesn't have.
	OwnershipOrphanedSection OwnershipReason = "orphaned-section"
)

// An Outdated file is one a check found would be written or removed.
type Outdated struct {
	Path   string
	Reason Reason
}

func (o Outdated) String() string {
	return fmt.Sprintf("File %s not up to date. Reason: %s", o.Path, o.Reason)
}

// A CheckError lists the files that a call without Write found out of date.
type CheckError struct {
	Files []Outdated
}

func (e *CheckError) Error() string {
	messages := make([]string, len(e.Files))
	for i, file := range e.Files {
		messages[i] = file.String()
	}

	return strings.Join(messages, ", ") + ". Set `Write` to write the changes."
}

// Is matches ErrCheck.
func (*CheckError) Is(target error) bool {
	return target == ErrCheck
}

//nolint:gochecknoglobals // Never changed
var ownershipMessages = map[OwnershipReason]string{
	OwnershipConflictedSection: "has a merge conflict in its manual sections",
	OwnershipEdited:            "was edited since it was generated",
	OwnershipMalformed:         "has a malformed signature or manual sections",
	OwnershipNotOwned:          "exists but is not marked as generated",
	OwnershipOrphanedSection:   "has manual sections with content that would be removed",
}

// An OwnershipError is an existing file that may not be overwritten or removed without Force.
type OwnershipError struct {
	// Err is the generatedsignature.MalformedError of a malformed file.
	Err    error
	Path   string
	Reason OwnershipReason
	// Detail says more, when there's more to say.
	Detail string
}

func (e *OwnershipError) Error() string {
	suffix := ""
	if e.Detail != "" {
		suffix = " (" + e.Detail + ")"
	}

	remedy := "Pass `force` to overwrite it."
	if e.Reason == OwnershipConflictedSection {
		remedy = "Resolve it there and try again. Passing `force` would discard what both sides wrote."
	}

	return fmt.Sprintf("File %s %s%s. %s", e.Path, ownershipMessages[e.Reason], suffix, remedy)
}

// Is matches ErrOwnership.
func (*OwnershipError) Is(target error) bool {
	return target == ErrOwnership
}

func (e *OwnershipError) Unwrap() error {
	return e.Err
}
