---
"@leyman/check-package": patch
---

Packages that are fine no longer fail:

- `engines.node` can be any range with an oldest version, like `^20.19.0 || >=22.12.0`. Only `>=` was accepted.
- A package with only a `bin` needs no types, and an export that isn't code, like `./styles.css`, isn't resolved as a module.
- A `prepack` or `prepare` script can print to stdout, which failed with a `SyntaxError`. When such a script fails, its output is in the error.
- A directory with nothing for Git to track, like a cache that ignores itself, doesn't have to be published.

`.gitignore` rules match case exactly, as in Git on Linux, so an unpublished `Logs/` isn't hidden by a `logs` rule. Are The Types Wrong's problems name the file and import they are about, once for all the resolutions they are found under, and an error of `tsc` leaves out the list of every declaration.
