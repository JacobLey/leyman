---
"xenever": minor
---

`xsi:type` naming another type on an element of `xs:anyType` is supported, where it threw `XeneverUnsupportedError`. The element is validated as the type named, and its value stays untyped, as it reads without `xsi:type`: what the type named validated isn't validated again by the global declarations its wildcards have. It may name any built-in type, unless the element has `blockBuiltins: true`, and any type its `types` lists, simple or complex. `loadXsd` gives an element of `xs:anyType` every named type that isn't abstract as its `types`, leaving out those its `block` rules out.
