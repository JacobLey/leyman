---
"xenever": patch
---

Collapsing whitespace removes only what XML calls whitespace: spaces, tabs and line breaks. A no-break space, a byte order mark and the other characters JavaScript's `trim` removes were dropped from both ends of a value, so `&#xA0;5` read as the `xs:int` 5. It is now invalid, and an `xs:token` keeps them.
