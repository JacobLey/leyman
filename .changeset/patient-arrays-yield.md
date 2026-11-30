---
"juniper-arbitrary": patch
---

Generating no longer hangs on `uniqueItems` arrays that can't fill `minItems`:

- When the items have too few distinct values, it throws `UnsatisfiableSchemaError` naming `uniqueItems`. Where the schema alone counts them (`null`, booleans, enums, integers between bounds, and unions of these), as in `arraySchema(booleanSchema()).uniqueItems(true).minItems(3)`, `makeArbitrary` throws at once, and an `anyOf` generates from its other branches. Otherwise generating throws once so many draws in a row turn up nothing new (16 per distinct item found, at least 1000) that a value still unseen is all but impossible, saying how many items it found in how many draws. Items that need nearly every value, such as all 1001 integers from 0 to 1000, still generate.
- Deep inside a collection, a union of types (`type: ['null', 'number']`, `anyOf`, `oneOf`) took only its first type, so unique arrays of it could hang. Only unions that lead back into a recursive schema stop at the depth limit now, so deep values vary in type too.

Values are checked against only their own properties, as juniper-validator now does: `{}` was taken to have a `constructor` (from its prototype), so it could be generated for `not: { properties: { constructor: { enum: [false] } } }`, which it matches.
