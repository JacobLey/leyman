---
"pg-dolly": minor
---

`connect()` rejects with a `PgDollyConnectionError` when the server can't be reached or refuses the connection. Its message says which server, whether that came from `DATABASE_URL`, and why. `pg`'s own error is its `cause`.
