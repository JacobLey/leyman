---
"unknown-error": patch
---

- `getErrorMessage` returns `'[unreadable message]'` for an error-shaped object whose `message` getter throws, as for an Error, rather than `'[object Object]'`.
- `formatError` no longer throws `RangeError: Invalid string length` on a cause chain thousands of levels deep with `maxDepth: Infinity`. Indentation stops growing at level 32.
- A stack that `toError`, `walkErrors` or `formatError` creates starts at the call into `unknown-error`, where the runtime has `Error.captureStackTrace`.
- Type `NonError`'s `name` as `'NonError'` rather than `string`.
