---
"unknown-error": patch
---

A stack that `toError`, `walkErrors` or `formatError` creates, for an error-like object without one or a `NonError`, starts at the call into `unknown-error` rather than in its own frames, where the runtime has `Error.captureStackTrace` (Node.js, Deno, Bun and current browsers). The README now also states that an error-like object's `cause` is kept as it is, not converted.
