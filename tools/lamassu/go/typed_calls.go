package lamassu

import (
	"context"
	"reflect"
)

// The typed calls: each encodes its structs, makes the untyped call, and decodes what it returns into new structs. A
// projection asks for its required views only: for optional views, use the untyped call. The calls are methods of the
// projection, table or authorization, except Update and Upsert, which take a patch type a method can't add.

// Lookup is what [Projection.Read] returns: a row that doesn't exist and one that is denied are both not found.
type Lookup[P any] struct {
	Found bool
	Value P
}

// Filtered is what [Projection.Filter] and [Projection.FromKeys] return: the rows allowed, in order, and how many were not.
type Filtered[P any] struct {
	Visible     []P
	DeniedCount int
}

// Paged is what [Projection.Page] returns: the visible rows, and the cursor to continue from (nil at the end).
type Paged[P any] struct {
	Visible    []P
	NextCursor any
}

// Paging is a typed page's options: [PageOptions] without its views, which the projection gives. Order names
// columns, as Go can't type a column's name: each must be a key column or one of the projection's views shows, checked
// when the page is asked for (else [KindUsage]).
type Paging struct {
	Fetch      Fetcher
	Cursor     CursorMode
	Limit      int
	After      any
	BatchSize  int
	MaxFetches int
	Order      []PageOrder
}

// Counting is a typed count's options: [CountOptions] without its views, which the projection gives.
type Counting struct {
	Fetch      Fetcher
	Cursor     CursorMode
	After      any
	BatchSize  int
	MaxFetches int
}

func (as *Projection[P, Row, Key]) on(gate *Gate) (string, Views, error) {
	return as.table.resource.name, Views{Required: as.views, Optional: nil}, as.table.on(gate)
}

// Read is [Gate.Read] of a typed key, returning the row as P.
func (as *Projection[P, Row, Key]) Read(ctx context.Context, gate *Gate, key Key) (Lookup[P], error) {
	resource, views, err := as.on(gate)
	if err != nil {
		return Lookup[P]{}, err
	}

	read, err := gate.Read(ctx, resource, as.table.key.encode(reflect.ValueOf(key)), views)
	if err != nil || !read.Found {
		return Lookup[P]{}, err
	}

	return Lookup[P]{Found: true, Value: *decodeRow[P](as.codec, read.Value)}, nil
}

// Filter is [Gate.Filter] of typed rows.
func (as *Projection[P, Row, Key]) Filter(ctx context.Context, gate *Gate, rows []Row) (Filtered[P],
	error,
) {
	resource, views, err := as.on(gate)
	if err != nil {
		return Filtered[P]{}, err
	}

	filtered, err := gate.Filter(ctx, resource, encodeAll(as.table.row, rows), views)
	if err != nil {
		return Filtered[P]{}, err
	}

	return Filtered[P]{Visible: decodeAll[P](as.codec, filtered.Visible), DeniedCount: filtered.DeniedCount}, nil
}

// Require is [Gate.Require] of typed rows: every row allowed, or a [KindDenied] error.
func (as *Projection[P, Row, Key]) Require(ctx context.Context, gate *Gate, rows []Row) ([]P, error) {
	resource, views, err := as.on(gate)
	if err != nil {
		return nil, err
	}

	required, err := gate.Require(ctx, resource, encodeAll(as.table.row, rows), views)
	if err != nil {
		return nil, err
	}

	return decodeAll[P](as.codec, required), nil
}

// FromKeys is [Gate.FromKeys] of typed keys.
func (as *Projection[P, Row, Key]) FromKeys(ctx context.Context, gate *Gate, keys []Key,
	mode KeysMode,
) (Filtered[P], error) {
	resource, views, err := as.on(gate)
	if err != nil {
		return Filtered[P]{}, err
	}

	filtered, err := gate.FromKeys(ctx, resource, encodeAll(as.table.key, keys), views, mode)
	if err != nil {
		return Filtered[P]{}, err
	}

	return Filtered[P]{Visible: decodeAll[P](as.codec, filtered.Visible), DeniedCount: filtered.DeniedCount}, nil
}

// Page is [Gate.Page] with the projection's views. Its fetcher returns untyped candidates: the table's
// [Table.Candidates] and [Table.KeyCandidates] write them from structs. In an ordered page a candidate's position
// holds the order columns too, which a Key struct can't: return the rows, or positions as [KeyCandidates] of maps.
func (as *Projection[P, Row, Key]) Page(ctx context.Context, gate *Gate, options Paging) (Paged[P],
	error,
) {
	resource, views, err := as.on(gate)
	if err != nil {
		return Paged[P]{}, err
	}

	page, err := gate.Page(ctx, resource, PageOptions{
		Views: views, Fetch: options.Fetch, Cursor: options.Cursor, Limit: options.Limit, After: options.After,
		BatchSize: options.BatchSize, MaxFetches: options.MaxFetches, Order: options.Order,
	})
	if err != nil {
		return Paged[P]{}, err
	}

	return Paged[P]{Visible: decodeAll[P](as.codec, page.Visible), NextCursor: page.NextCursor}, nil
}

// CountVisible is [Gate.CountVisible] with the projection's views.
func (as *Projection[P, Row, Key]) CountVisible(ctx context.Context, gate *Gate, options Counting) (
	CountResult, error,
) {
	resource, views, err := as.on(gate)
	if err != nil {
		return CountResult{}, err
	}

	return gate.CountVisible(ctx, resource, CountOptions{
		Views: views.Required, Fetch: options.Fetch, Cursor: options.Cursor, After: options.After,
		BatchSize: options.BatchSize, MaxFetches: options.MaxFetches,
	})
}

// Authorization is what a typed write decided: the untyped outcome, and what [Authorization.Apply] needs to hand its applier
// structs.
type Authorization[P, Row any] struct {
	Authorized

	rows *codec
	as   *codec
}

// Create is [Gate.Authorize] of a new row, returning the projection's row when applied.
func (as *Projection[P, Row, Key]) Create(ctx context.Context, gate *Gate, row Row) (
	Authorization[P, Row], error,
) {
	resource, _, err := as.on(gate)
	if err != nil {
		return Authorization[P, Row]{}, err
	}

	decided, err := gate.Authorize(ctx, resource, WriteRequest{
		Op: keyCreate, Row: as.table.row.encode(reflect.ValueOf(row)), Key: nil, Patch: nil, Views: as.views,
		Optional: nil, OnConflict: nil,
	})

	return Authorization[P, Row]{Authorized: decided, rows: as.table.row, as: as.codec}, err
}

// Update is [Gate.Authorize] of an update op on the row of a key, returning the projection's row when applied.
func Update[Patch, P, Row, Key any](ctx context.Context, gate *Gate, update *Op[Patch, Row, Key],
	projection *Projection[P, Row, Key], key Key, patch Patch,
) (Authorization[P, Row], error) {
	resource, _, err := projection.on(gate)
	if err == nil && update.table != projection.table {
		err = usageError("the op and the projection are bound to different tables")
	}

	if err != nil {
		return Authorization[P, Row]{}, err
	}

	decided, err := gate.Authorize(ctx, resource, WriteRequest{
		Op: update.name, Row: nil, Key: projection.table.key.encode(reflect.ValueOf(key)),
		Patch: update.codec.encode(reflect.ValueOf(patch)), Views: projection.views, Optional: nil, OnConflict: nil,
	})

	return Authorization[P, Row]{Authorized: decided, rows: projection.table.row, as: projection.codec}, err
}

// Delete is [Gate.Authorize] of a delete of the row of a key.
func (table *Table[Row, Key]) Delete(ctx context.Context, gate *Gate, key Key) (
	Authorization[struct{}, Row], error,
) {
	if err := table.on(gate); err != nil {
		return Authorization[struct{}, Row]{}, err
	}

	decided, err := gate.Authorize(ctx, table.resource.name, WriteRequest{
		Op: keyDelete, Row: nil, Key: table.key.encode(reflect.ValueOf(key)), Patch: nil, Views: nil, Optional: nil,
		OnConflict: nil,
	})

	return Authorization[struct{}, Row]{Authorized: decided, rows: table.row, as: &codec{fields: nil}}, err
}

// Upsert is [Gate.Authorize] of an upsert: the new row, or the update op's patch when the row exists.
func Upsert[Patch, P, Row, Key any](ctx context.Context, gate *Gate, projection *Projection[P, Row, Key], row Row,
	onConflict *Op[Patch, Row, Key], patch Patch,
) (Authorization[P, Row], error) {
	resource, _, err := projection.on(gate)
	if err == nil && onConflict.table != projection.table {
		err = usageError("the op and the projection are bound to different tables")
	}

	if err != nil {
		return Authorization[P, Row]{}, err
	}

	decided, err := gate.Authorize(ctx, resource, WriteRequest{
		Op: keyUpsert, Row: projection.table.row.encode(reflect.ValueOf(row)), Key: nil, Patch: nil, Views: projection.views,
		Optional: nil, OnConflict: &OnConflict{Op: onConflict.name, Patch: onConflict.codec.encode(reflect.ValueOf(patch))},
	})

	return Authorization[P, Row]{Authorized: decided, rows: projection.table.row, as: projection.codec}, err
}

// TypedWrite is what a [TypedApplier] is asked to write: [ApplierInput] with structs.
type TypedWrite[Row any] struct {
	Kind     WriteKind
	Resource string
	Op       string
	Rows     []TypedRow[Row]
}

// TypedRow is [ApplierRow] with structs: Row for a create, Before for an update or delete, each a struct of its own.
type TypedRow[Row any] struct {
	Key    map[string]any
	Row    *Row
	Set    map[string]any
	Before *Row
}

// TypedApplier is an [Applier] of structs: it returns each row as written, or nil for one it found changed or gone.
type TypedApplier[Row any] func(ctx context.Context, write TypedWrite[Row]) ([]*Row, error)

// Written is what [Authorization.Apply] did: ok with each row written as the projection, or conflict.
type Written[P any] struct {
	Outcome AppliedOutcome
	After   []P
}

// Apply is [Gate.Apply] of a typed write: the applier gets structs, and what it returns is checked as [Gate.Apply]
// checks it. An authorization that wasn't approved is a usage error, as an approval the gate didn't make is.
func (authorization Authorization[P, Row]) Apply(ctx context.Context, gate *Gate, applier TypedApplier[Row]) (
	Written[P], error,
) {
	if applier == nil {
		return Written[P]{}, usageError("Apply needs an applier: a function that writes the rows and returns each " +
			"as written")
	}

	applied, err := gate.Apply(ctx, authorization.Approval, func(ctx context.Context, input ApplierInput) (
		[]map[string]any, error,
	) {
		rows := make([]TypedRow[Row], len(input.Rows))
		for index, row := range input.Rows {
			rows[index] = TypedRow[Row]{
				Key: row.Key, Row: decodeRow[Row](authorization.rows, row.Row), Set: row.Set,
				Before: decodeRow[Row](authorization.rows, row.Before),
			}
		}

		written, err := applier(ctx, TypedWrite[Row]{
			Kind: input.Kind, Resource: input.Resource, Op: input.Op, Rows: rows,
		})
		if err != nil {
			return nil, err
		}

		out := make([]map[string]any, len(written))
		for index, row := range written {
			if row != nil {
				out[index] = authorization.rows.encode(reflect.ValueOf(row).Elem())
			}
		}

		return out, nil
	})
	if err != nil || applied.Outcome != AppliedOK {
		return Written[P]{Outcome: applied.Outcome, After: nil}, err
	}

	return Written[P]{Outcome: AppliedOK, After: decodeAll[P](authorization.as, applied.After)}, nil
}
