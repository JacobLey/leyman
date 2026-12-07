---
"xenever": minor
---

`xsi:type` on an element of a simple type is supported, where it threw `XeneverUnsupportedError`. The element is validated as the type named, and read as its own type, so its value keeps its shape. It may name the element's own type, a built-in type derived from it (such as `xs:token` on an element of `xs:string`), or one of its `types`: named simple types derived from it, and named complex types with `text` that extend it with attributes. `blockBuiltins: true` rules out the built-in types, as XSD's `block="restriction"` does.

Simple types have a `name` and `namespace` for `xsi:type` to name them by, which the new `x.named` builder gives. A simple type with neither a name nor facets is the built-in type of its kind, so `x.int()` is `xs:int`. `loadXsd` names each global simple type, `xs:anySimpleType` and the built-in list types, and gives an element of a simple type the named types derived from it as its `types`, and `blockBuiltins` when its `block` lists `restriction`. Generated files name their simple types with `x.named`.

`unsafeIgnoreDerivedTypes` leaves out only the `types` of elements of complex types, as those of simple types never change a value's shape.
