---
"@leyman/nx-plugin": minor
---

`coverage-report` counts a callback that no test calls as an uncovered function. c8 leaves out one that shares its line with code that ran, such as the comparator in `xs.toSorted((a, b) => a - b)` or the handler in `promise.catch(() => {})`, so a package could be at 100% without ever calling it. `/* c8 ignore next */` applies to it as to other functions.
