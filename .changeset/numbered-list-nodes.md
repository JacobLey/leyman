---
"haywire": patch
---

`toMermaid()` numbers the bindings of a list in list order (`binding 1 of 2`). They share the list's id, so a `list()` and a `list('multi')` binding with the same scope used to be drawn as two identical nodes.
