package server

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/JacobLey/leyman/demos/openapi/go/notes"
)

// Handlers answer every operation in the document. Each gets a request that already matched the document, with its
// parameters' defaults filled in, and answers with one of the responses the document allows, by setting one field of
// its result. Each acts for the caller, and sees only the caller's notes. An error is a 500, reported to OnError.
type Handlers interface {
	ListNotes(ctx context.Context, caller Caller, request notes.ListNotesRequest) (notes.ListNotesResult, error)
	CreateNote(ctx context.Context, caller Caller, request notes.CreateNoteRequest) (notes.CreateNoteResult, error)
	GetNote(ctx context.Context, caller Caller, request notes.GetNoteRequest) (notes.GetNoteResult, error)
}

// DB is what PostgresHandlers query: a *pgxpool.Pool, or a single connection.
type DB interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// PostgresHandlers are the operations on the notes table of the database package's schema.sql, with plain SQL.
// Another user's note is as missing as one that doesn't exist, so an id says nothing about whose it is.
type PostgresHandlers struct {
	db DB
}

// NewPostgresHandlers queries db, which they never close.
func NewPostgresHandlers(db DB) PostgresHandlers {
	return PostgresHandlers{db: db}
}

// isoMillis is how the TypeScript server writes a time (JavaScript's toISOString), so a note reads the same from
// either server: UTC, to the millisecond.
const isoMillis = "2006-01-02T15:04:05.000Z"

const noteColumns = "id::text, title, body, created_at"

// row is a row of the notes table: the note as the API returns it, and its place in the list.
type row struct {
	note  notes.Note
	place position
}

func scanRow(from pgx.Row) (row, error) {
	var scanned row

	note, place := &scanned.note, &scanned.place
	if err := from.Scan(&note.ID, &note.Title, &note.Body, &place.createdAt); err != nil {
		return row{}, fmt.Errorf("reading a note: %w", err)
	}

	note.CreatedAt = place.createdAt.UTC().Format(isoMillis)
	place.id = note.ID

	return scanned, nil
}

// containing is a LIKE pattern matching text anywhere. %, _ and a backslash in it match themselves, escaped with
// Postgres's default escape character: https://www.postgresql.org/docs/current/functions-matching.html#FUNCTIONS-LIKE
func containing(text string) string {
	escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(text)

	return "%" + escaped + "%"
}

// ListNotes is a page of the caller's notes, newest first: those whose title contains q (ignoring case) when given, and
// from after the cursor when given.
func (h PostgresHandlers) ListNotes(
	ctx context.Context,
	caller Caller,
	request notes.ListNotesRequest,
) (notes.ListNotesResult, error) {
	// The limit is the spec's default unless given, filled in by validation. One more says whether there is a next page
	matching, args := "owner = $1", []any{caller.Subject, request.Query.Limit + 1}

	if request.Query.Q != nil {
		args = append(args, containing(*request.Query.Q))
		matching += fmt.Sprintf(" AND title ILIKE $%d", len(args))
	}

	if request.Query.Cursor != nil {
		after, ok := decodeCursor(*request.Query.Cursor)
		if !ok {
			return notes.ListNotesResult{BadRequest: &notes.ApiError{
				Code: invalidRequest, Message: "query/cursor must be a nextCursor this API gave",
			}}, nil
		}

		// Compared as a pair, so the index starts right there:
		// https://www.postgresql.org/docs/current/functions-comparisons.html#ROW-WISE-COMPARISON
		args = append(args, after.createdAt, after.id)
		matching += fmt.Sprintf(" AND (created_at, id) < ($%d, $%d)", len(args)-1, len(args))
	}

	rows, err := h.db.Query(ctx, "SELECT "+noteColumns+" FROM notes WHERE "+matching+
		" ORDER BY created_at DESC, id DESC LIMIT $2", args...)
	if err != nil {
		return notes.ListNotesResult{}, fmt.Errorf("listing notes: %w", err)
	}

	found, err := pgx.CollectRows(rows, func(from pgx.CollectableRow) (row, error) { return scanRow(from) })
	if err != nil {
		return notes.ListNotesResult{}, fmt.Errorf("listing notes: %w", err)
	}

	page := &notes.NoteList{Items: []notes.Note{}, NextCursor: nil}

	if int64(len(found)) > request.Query.Limit {
		found = found[:request.Query.Limit]
		next := encodeCursor(found[len(found)-1].place)
		page.NextCursor = &next
	}

	for _, listed := range found {
		page.Items = append(page.Items, listed.note)
	}

	return notes.ListNotesResult{OK: page}, nil
}

// CreateNote adds a note, as the caller's.
func (h PostgresHandlers) CreateNote(
	ctx context.Context,
	caller Caller,
	request notes.CreateNoteRequest,
) (notes.CreateNoteResult, error) {
	created, err := scanRow(h.db.QueryRow(ctx, "INSERT INTO notes (owner, title, body) VALUES ($1, $2, $3) RETURNING "+noteColumns,
		caller.Subject, request.Body.Title, request.Body.Body))
	if err != nil {
		return notes.CreateNoteResult{}, err
	}

	return notes.CreateNoteResult{Created: &created.note}, nil
}

// GetNote is one of the caller's notes, or a 404.
func (h PostgresHandlers) GetNote(
	ctx context.Context,
	caller Caller,
	request notes.GetNoteRequest,
) (notes.GetNoteResult, error) {
	found, err := scanRow(h.db.QueryRow(ctx, "SELECT "+noteColumns+" FROM notes WHERE id = $1 AND owner = $2",
		request.Path.NoteID, caller.Subject))
	if errors.Is(err, pgx.ErrNoRows) {
		return notes.GetNoteResult{
			NotFound: &notes.ApiError{Code: "not_found", Message: "No note " + request.Path.NoteID},
		}, nil
	}

	if err != nil {
		return notes.GetNoteResult{}, err
	}

	return notes.GetNoteResult{OK: &found.note}, nil
}
