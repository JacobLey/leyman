---
"entry-script": minor
---

Add `ExpectedError`, for a failure the user caused, such as a bad flag or a missing file. When `main` rejects with one, its message and `cause` chain are printed without a stack, and the process exits with code 1. Any other error is still an unhandled rejection, printed with its stack.

An entry point that exports an `EntryScript` by name, but has no default export, now fails with a message saying to export it as the default, rather than exiting with code 0 having run nothing.

`MainNotImplementedError`'s message now names the class, says whether the static or the instance `main` was called, and how to fix it.
