---
"juniper-arbitrary": patch
---

Generating no longer hangs on `uniqueItems` arrays that can't fill `minItems`:

- When the items have too few distinct values, such as `arraySchema(booleanSchema()).uniqueItems(true).minItems(3)`, it throws `UnsatisfiableSchemaError`.
- Deep inside a collection, a union of types (`type: ['null', 'number']`, `anyOf`, `oneOf`) took only its first type, so unique arrays of it could hang. Only unions that lead back into a recursive schema stop at the depth limit now, so deep values vary in type too.

Values are checked against only their own properties, as juniper-validator now does: `{}` was taken to have a `constructor` (from its prototype), so it could be generated for `not: { properties: { constructor: { enum: [false] } } }`, which it matches.
