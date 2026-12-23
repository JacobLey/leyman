---
"juniper": patch
---

A nullable schema combined with a recursive definition that accepts `null` accepts it too. `objectSchema().nullable().allOf(defineRecursive<T | null>(...))` was typed nullable, but its `type` left `null` out. Serializing deeply nested `oneOf` and `if` no longer doubles the work at each level.
