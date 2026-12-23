---
"xenever": patch
---

Matching a value against a `pattern` takes time in proportion to its length, whatever the pattern. Patterns were matched by JavaScript regular expressions, which backtrack: `([a-zA-Z0-9]+)*` took 3 seconds to reject 28 letters and a `!`, and twice as long for every letter more. They are now matched as the content of elements is, reading each character once.
