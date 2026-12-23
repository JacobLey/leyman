---
"xenever": patch
---

Matching a value against a `pattern` takes time in proportion to its length, whatever the pattern. Patterns were matched by JavaScript regular expressions, which backtrack: `([a-zA-Z0-9]+)*` took 3 seconds to reject 28 letters and a `!`, and twice as long for every letter more. They are now matched as the content of elements is, reading each character once. That costs more for a simple pattern, about 20 to 30 ns a character where the regular expression took 1.5 to 3, so 0.03 ms for a value of 1,000 characters.
