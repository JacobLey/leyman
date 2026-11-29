---
"xenever": patch
---

An `ordered` name that matches no complex type with child elements now throws `XeneverOptionError`, a `XeneverError`, rather than a `TypeError`, and suggests the names with its local name when it matches nothing, as when the namespace is left out. The CLI prints a bad `--ordered` without a stack.
