---
"enum-to-array": patch
---

Type a `Record<string, number>` (or any index signature) as an array of its key and value types, and an interface whose properties are all optional as an array of its members, instead of the empty tuple `[]`. Numeric keys are typed as the strings `Object.keys` returns (`'1'`, not `1`), and an `as const` object's numeric keys are no longer left out of the result type. The README now says results follow `Object.keys` order, not declaration order.
