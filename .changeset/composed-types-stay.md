---
"juniper": patch
---

Types that were lost between calls are kept:

- An array or tuple keeps the type of its `allOf`, `anyOf`, `oneOf` and `if` after `.nullable()`, `.not()` and `.items()`. `arraySchema().allOf(numbers).nullable()` was typed `any[] | null`.
- A schema stays one builder after `.not(x)` where `x` had `null` excluded itself. It was typed as a union of two, so methods such as `.required()` didn't compile.
