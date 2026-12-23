---
"unknown-error": patch
---

`walkErrors` and `formatError` no longer throw a `RangeError` for an `AggregateError` with more than about 120,000 entries, or for a stack with that many lines. One walk now visits at most 100,000 entries of `errors` in all, so an `errors` getter that makes up new errors on each read can't keep it going until memory runs out. The error whose entries were left out has `truncated: true`, and `formatError` prints a `… more errors omitted` line under it.

`formatError` prints one header for an error whose stack starts with another name. Node.js's own errors (`TypeError [ERR_INVALID_ARG_TYPE]: …`) keep theirs, and an error that got its `name` after its stack was captured is printed with that name.

`toError` no longer throws when `Error.prototype` is frozen.
