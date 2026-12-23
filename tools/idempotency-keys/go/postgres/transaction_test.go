package postgres_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	idempotencykeys "github.com/JacobLey/leyman/tools/idempotency-keys/go"
	"github.com/JacobLey/leyman/tools/idempotency-keys/go/postgres"
)

var (
	errDied     = errors.New("process died")
	errConflict = errors.New("still running")
	errMismatch = errors.New("key used on another request")
)

// orders is a server that handles each request in one transaction, which holds its claim, its order and its stored
// response, so they are committed together or not at all: the example of the docs' "One transaction with your writes".
type orders struct {
	keysTable   string
	table       string
	lockTimeout string
}

// insertOrder writes an order in a request's transaction, and answers the request.
type insertOrder func(ctx context.Context, dbTx pgx.Tx) (idempotencykeys.StoredResponse, error)

func (o orders) create(
	ctx context.Context,
	params idempotencykeys.BeginParams,
	insert insertOrder,
) (idempotencykeys.StoredResponse, error) {
	var response idempotencykeys.StoredResponse

	// Commits when the function returns nil, and otherwise rolls back
	err := pgx.BeginFunc(ctx, pool, func(dbTx pgx.Tx) error {
		// A duplicate waits on the first request's row, in Postgres, so this bounds its wait
		if _, err := dbTx.Exec(ctx, "SELECT set_config('lock_timeout', $1, true)", o.lockTimeout); err != nil {
			return fmt.Errorf("lock timeout: %w", err)
		}

		store, err := postgres.NewStore(dbTx, postgres.StoreOptions{Table: o.keysTable})
		if err != nil {
			return fmt.Errorf("store: %w", err)
		}

		// Never called here: Respond returns the store's error itself, and without a notifier nothing is announced
		onError := func(err error, _ string) { panic(err) }

		keys, err := idempotencykeys.New(store, onError)
		if err != nil {
			return fmt.Errorf("keys: %w", err)
		}

		response, err = answer(ctx, keys, params, func(ctx context.Context) (idempotencykeys.StoredResponse, error) {
			return insert(ctx, dbTx)
		})

		return err
	})
	if err != nil {
		return idempotencykeys.StoredResponse{}, err //nolint:wrapcheck // Wrapped above
	}

	// Sent only now that it is committed
	return response, nil
}

// answer runs a request that holds its key, and replays or refuses any other.
func answer(
	ctx context.Context,
	keys *idempotencykeys.Keys,
	params idempotencykeys.BeginParams,
	run func(ctx context.Context) (idempotencykeys.StoredResponse, error),
) (idempotencykeys.StoredResponse, error) {
	result, err := keys.Begin(ctx, params)
	if err != nil {
		return idempotencykeys.StoredResponse{}, fmt.Errorf("begin: %w", err)
	}

	switch result.Outcome {
	case idempotencykeys.OutcomeReplay:
		return *result.Response, nil
	case idempotencykeys.OutcomeConflict:
		return idempotencykeys.StoredResponse{}, errConflict
	case idempotencykeys.OutcomeMismatch:
		return idempotencykeys.StoredResponse{}, errMismatch
	case idempotencykeys.OutcomeRun:
	}

	// An error rolls everything back, the key included, so a retry runs again
	response, err := run(ctx)
	if err != nil {
		return idempotencykeys.StoredResponse{}, err
	}

	if _, err := result.Attempt.Respond(ctx, response); err != nil {
		return idempotencykeys.StoredResponse{}, fmt.Errorf("respond: %w", err)
	}

	return response, nil
}

func (o orders) insert(ctx context.Context, dbTx pgx.Tx) (idempotencykeys.StoredResponse, error) {
	var id int
	if err := dbTx.QueryRow(ctx, "INSERT INTO "+o.table+" DEFAULT VALUES RETURNING id").Scan(&id); err != nil {
		return idempotencykeys.StoredResponse{}, fmt.Errorf("insert: %w", err)
	}

	return idempotencykeys.StoredResponse{Headers: nil, Body: fmt.Append(nil, id), Status: http.StatusCreated}, nil
}

func (o orders) count(t *testing.T) int {
	t.Helper()

	var count int
	if err := pool.QueryRow(t.Context(), "SELECT count(*) FROM "+o.table).Scan(&count); err != nil {
		t.Fatal(err)
	}

	return count
}

func newOrders(t *testing.T) orders {
	t.Helper()

	created := orders{keysTable: newTable(t), table: uniqueName("orders_test_"), lockTimeout: "10s"}
	if _, err := pool.Exec(t.Context(), "CREATE TABLE "+created.table+" (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY)"); err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP TABLE "+created.table)
	})

	return created
}

func orderParams() idempotencykeys.BeginParams {
	return idempotencykeys.BeginParams{Scope: "user_1", Operation: "createOrder", Key: "k1", Fingerprint: fingerprint}
}

func TestATransactionRunsARetryAtOnceWhenTheFirstDiedAfterItsWrite(t *testing.T) {
	t.Parallel()

	shop := newOrders(t)

	_, err := shop.create(t.Context(), orderParams(), func(ctx context.Context, dbTx pgx.Tx) (idempotencykeys.StoredResponse, error) {
		if _, err := shop.insert(ctx, dbTx); err != nil {
			return idempotencykeys.StoredResponse{}, err
		}

		return idempotencykeys.StoredResponse{}, errDied
	})
	if !errors.Is(err, errDied) || shop.count(t) != 0 {
		t.Fatalf("got %v, %d orders", err, shop.count(t))
	}

	retry, err := shop.create(t.Context(), orderParams(), shop.insert)
	if err != nil || retry.Status != http.StatusCreated {
		t.Fatalf("got %+v, %v", retry, err)
	}

	replay, err := shop.create(t.Context(), orderParams(), shop.insert)
	if err != nil || string(replay.Body) != string(retry.Body) || shop.count(t) != 1 {
		t.Fatalf("got %+v, %v, %d orders", replay, err, shop.count(t))
	}
}

func TestATransactionOrdersOnceForManyRequestsAtOnce(t *testing.T) {
	t.Parallel()

	const requests = 8

	shop := newOrders(t)
	bodies := make([]string, requests)

	var group sync.WaitGroup
	for index := range requests {
		group.Go(func() {
			response, err := shop.create(t.Context(), orderParams(), shop.insert)
			if err != nil {
				t.Error(err)
			}

			bodies[index] = string(response.Body)
		})
	}

	group.Wait()

	for _, body := range bodies {
		if body != bodies[0] {
			t.Errorf("got %q", bodies)
		}
	}

	if count := shop.count(t); count != 1 {
		t.Errorf("got %d orders", count)
	}
}

func TestATransactionFailsADuplicateWhoseWaitRunsOut(t *testing.T) {
	t.Parallel()

	const lockNotAvailable = "55P03"

	shop := newOrders(t)
	impatient := shop
	impatient.lockTimeout = "20ms"

	_, err := shop.create(t.Context(), orderParams(), func(ctx context.Context, dbTx pgx.Tx) (idempotencykeys.StoredResponse, error) {
		_, err := impatient.create(ctx, orderParams(), shop.insert)
		if pgErr := new(pgconn.PgError); !errors.As(err, &pgErr) || pgErr.Code != lockNotAvailable {
			t.Errorf("got %v", err)
		}

		return shop.insert(ctx, dbTx)
	})
	if err != nil || shop.count(t) != 1 {
		t.Fatalf("got %v, %d orders", err, shop.count(t))
	}
}

func TestATransactionLeavesNothingWhenAStatementFailedUnnoticed(t *testing.T) {
	t.Parallel()

	shop := newOrders(t)

	_, err := shop.create(t.Context(), orderParams(), func(ctx context.Context, dbTx pgx.Tx) (idempotencykeys.StoredResponse, error) {
		response, err := shop.insert(ctx, dbTx)
		if _, divideErr := dbTx.Exec(ctx, "SELECT 1 / 0"); divideErr == nil {
			t.Error("expected a failed statement")
		}

		return response, err
	})
	if err == nil || shop.count(t) != 0 {
		t.Fatalf("got %v, %d orders", err, shop.count(t))
	}
}
