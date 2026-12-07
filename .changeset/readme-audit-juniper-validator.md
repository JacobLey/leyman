---
"juniper-validator": patch
---

The README typed `makeValidator`'s options as `AjvOptions`, which isn't exported, and now names the exported `ValidatorOptions`. It also says how `coerceTypes`, `useDefaults` and `removeAdditional` change the value: `validate` returns the coerced value, while `is` and `assert` reject a value that only matches once coerced.
