---
"juniper-validator": patch
---

`validate` and `assert` no longer throw a `TypeError` when an issue is inside a value that Ajv then replaced or removed. With `coerceTypes: 'array'`, a `oneOf` of an array of numbers, a string and `null` did so for `['']`. With `removeAdditional` and `allErrors`, so did an `allOf` where one part fails inside a property that another removes. The issue's path still says where the value was.
