---
"juniper": minor
---

`enumSchema({ enum: ['a', 'b'] })` is typed `'a' | 'b'` without `as const`, as are the values passed to `enum()` and `enums()`. They were typed `string`. Types only narrow, and `as const` still works. A variable declared as a `string[]` is still typed `string`.
