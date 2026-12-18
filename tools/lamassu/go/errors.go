package lamassu

import (
	"fmt"
	"slices"
	"strings"
)

// Kind is the kind of an [Error], one of SPEC.md section 9's.
type Kind string

// The kinds of [Error] (SPEC.md section 9). An error the application's own code returns (a loader, a code rule, the
// audit sink) is none of these: the call fails with that error, unchanged. The one exception is a cursor's open (see
// [SealedCursors]): SPEC.md section 7.7 makes an after it fails on a usage error, which keeps open's error as its
// [Error.Cause].
const (
	// KindShape is a policy document that doesn't match SPEC.md section 2.
	KindShape Kind = "shape"
	// KindMeaning is a policy document that doesn't mean something (SPEC.md section 3).
	KindMeaning Kind = "meaning"
	// KindUsage is an invalid gate input or call argument, or a missing required source.
	KindUsage Kind = "usage"
	// KindRow is a row the caller handed in that lacks a needed column, or has one of the wrong type.
	KindRow Kind = "row"
	// KindLoader is a loader that broke its contract (SPEC.md section 7.2).
	KindLoader Kind = "loader"
	// KindDenied is a required row and view that was denied, with the verdicts of every denied one.
	KindDenied Kind = "denied"
	// KindApply is an applier that broke its contract: what it returned isn't one row (or nil) per row approved,
	// exactly as approved (SPEC.md section 14.3).
	KindApply Kind = "apply"
)

// Sentinels for [errors.Is]: an [*Error] is each of the one of its kind.
var (
	ErrShape   = &Error{Kind: KindShape, Path: "", Message: "", Verdicts: nil, Cause: nil}
	ErrMeaning = &Error{Kind: KindMeaning, Path: "", Message: "", Verdicts: nil, Cause: nil}
	ErrUsage   = &Error{Kind: KindUsage, Path: "", Message: "", Verdicts: nil, Cause: nil}
	ErrRow     = &Error{Kind: KindRow, Path: "", Message: "", Verdicts: nil, Cause: nil}
	ErrLoader  = &Error{Kind: KindLoader, Path: "", Message: "", Verdicts: nil, Cause: nil}
	ErrDenied  = &Error{Kind: KindDenied, Path: "", Message: "", Verdicts: nil, Cause: nil}
	ErrApply   = &Error{Kind: KindApply, Path: "", Message: "", Verdicts: nil, Cause: nil}
)

// Error is every error lamassu itself reports, of one of SPEC.md section 9's kinds. Match it with [errors.As], or its
// kind with [errors.Is] and the sentinel of that kind ([ErrShape], [ErrUsage], ...).
type Error struct {
	// Kind says what went wrong.
	Kind Kind
	// Path is the JSON pointer (RFC 6901) into the policy document of a shape or meaning error, and empty otherwise
	// (where it is also the pointer of the whole document).
	Path string
	// Message says what is wrong, for a person: its wording isn't specified.
	Message string
	// Verdicts are, for a denied error, the verdict of every denied required row and view, in row order then view
	// order.
	Verdicts []Verdict
	// Cause is the application's own error behind this one, nil for none: what a cursor's open returned, for the usage
	// error of an after it couldn't open. [errors.Is] and [errors.As] reach it, so a cancelled context or an outage
	// inside open still reads as one.
	Cause error
}

// Error describes the error, starting with its kind.
func (e *Error) Error() string {
	if e.Kind == KindDenied {
		return "lamassu denied: " + deniedMessage(e.Verdicts)
	}

	if e.Kind == KindShape || e.Kind == KindMeaning {
		path := e.Path
		if path == "" {
			path = "/"
		}

		return fmt.Sprintf("lamassu %s error at %s: %s", e.Kind, path, e.Message)
	}

	if e.Cause != nil {
		return fmt.Sprintf("lamassu %s error: %s: %v", e.Kind, e.Message, e.Cause)
	}

	return fmt.Sprintf("lamassu %s error: %s", e.Kind, e.Message)
}

// Unwrap returns the error's cause, nil for none.
func (e *Error) Unwrap() error {
	return e.Cause
}

// Is reports whether target is the sentinel of the error's kind.
func (e *Error) Is(target error) bool {
	sentinel, ok := target.(*Error)

	return ok && sentinel.Kind == e.Kind &&
		slices.Contains([]*Error{ErrShape, ErrMeaning, ErrUsage, ErrRow, ErrLoader, ErrDenied, ErrApply}, sentinel)
}

// namedInMessage is how many denied rows and views the message of a denied error names; its verdicts list them all.
const namedInMessage = 3

func deniedMessage(verdicts []Verdict) string {
	named := make([]string, 0, namedInMessage)
	for index, verdict := range verdicts {
		if index == namedInMessage {
			named = append(named, "...")

			break
		}

		named = append(named, fmt.Sprintf("%s.%s %s", verdict.Resource, verdict.View, jsonText(verdict.Key)))
	}

	return fmt.Sprintf("%d of the required rows and views: %s", len(verdicts), strings.Join(named, ", "))
}

func policyError(kind Kind, path, format string, args ...any) *Error {
	return &Error{Kind: kind, Path: path, Message: fmt.Sprintf(format, args...), Verdicts: nil, Cause: nil}
}

func shapeError(path, format string, args ...any) *Error {
	return policyError(KindShape, path, format, args...)
}

func meaningError(path, format string, args ...any) *Error {
	return policyError(KindMeaning, path, format, args...)
}

func usageError(format string, args ...any) *Error {
	return policyError(KindUsage, "", format, args...)
}

// rowError is a bad column of a row the caller handed in.
func rowError(resource, column, message string) *Error {
	return policyError(KindRow, "", "%s.%s %s", resource, column, message)
}

// loaderError is a loader, named by what it loads, that broke its contract.
func loaderError(name, format string, args ...any) *Error {
	return policyError(KindLoader, "", "loader "+name+": "+format, args...)
}

// applyError is an applier that broke its contract.
func applyError(resource, format string, args ...any) *Error {
	return policyError(KindApply, "", "applier of "+resource+": "+format, args...)
}

func deniedError(verdicts []Verdict) *Error {
	return &Error{Kind: KindDenied, Path: "", Message: "", Verdicts: verdicts, Cause: nil}
}
