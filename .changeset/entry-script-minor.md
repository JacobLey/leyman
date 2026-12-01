---
"entry-script": minor
---

- Add `ExpectedError`, for a failure the user caused. When `main` rejects with one, its message and `cause` chain are printed without a stack, and the process exits with code 1.
- An entry point that exports an `EntryScript` by name but has no default export fails, saying to export it as the default, instead of exiting with code 0 having run nothing.
- `MainNotImplementedError`'s message names the class, whether the static or the instance `main` was called, and how to fix it.
