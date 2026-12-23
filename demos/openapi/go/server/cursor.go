package server

import (
	"encoding/base64"
	"fmt"
	"regexp"
	"strconv"
	"time"
)

// position is a note's place in the list, newest first: its time, then its id, which tells apart notes made at the same
// moment.
type position struct {
	createdAt time.Time
	id        string
}

// cursorFormat is milliseconds since 1970 and a UUID. At most 15 digits, which any timestamptz can hold.
var cursorFormat = regexp.MustCompile(`^(\d{1,15})\.([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$`)

// encodeCursor writes a note's place as a cursor, which the TypeScript server reads too. It isn't signed or encrypted:
// it says nothing the caller wasn't just sent, and one that's made up only starts the caller's own notes from somewhere
// else.
func encodeCursor(at position) string {
	return base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, "%d.%s", at.createdAt.UnixMilli(), at.id))
}

// decodeCursor reads a cursor back, or reports false when no server wrote it.
func decodeCursor(cursor string) (position, bool) {
	none := position{createdAt: time.Time{}, id: ""}

	text, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return none, false
	}

	parts := cursorFormat.FindSubmatch(text)
	if parts == nil {
		return none, false
	}

	millis, err := strconv.ParseInt(string(parts[1]), 10, 64)

	return position{createdAt: time.UnixMilli(millis), id: string(parts[2])}, err == nil
}
