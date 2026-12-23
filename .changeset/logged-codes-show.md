---
"unknown-error": minor
---

`formatError` prints an error's own `code` after its stack, as `code: "ECONNREFUSED"`, when it is a string or a number.

`toError`, `getErrorMessage`, `walkErrors` and `formatError` take an `ErrorEvent`, which a browser passes to the `error` listeners of a window or worker, for the error it reports. It was rebuilt from its message, which lost the error's stack, name and cause.
