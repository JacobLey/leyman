---
"parse-cwd": patch
"barrelify": patch
"load-populate-files": patch
"nx-lifecycle": patch
---

A command given `--cwd` twice fails, instead of ignoring both and running in the current directory, where barrelify could rewrite every barrel. `parseCwd` took the array it got for an options object without a `cwd`, and now rejects with a `TypeError`.

`barrelify` and `load-populate-files` also print a `--cwd` that doesn't exist without a stack trace.
