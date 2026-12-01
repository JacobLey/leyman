---
"juniper-arbitrary": patch
---

- Require `fast-check` 4.9.0 or later (was `^4.0.0`), so an arbitrary made from a `pattern` can shrink a value it didn't generate.
- Lower the `juniper` peer range to `^2.6.0`, the oldest Juniper it is tested with.
- Throw `UnsatisfiableSchemaError` while building when a value would need more than 100,000 items, characters or properties, instead of running out of memory or failing inside fast-check.
- An `UnsatisfiableSchemaError`'s `path` points at the part of the schema that rules out every value, e.g. `#/properties/a/properties/b/items`, rather than always at `#`.
- Generate strings for overlapping patterns, such as `startsWith('C-')` beside a `pattern`, and for `startsWith()` or `endsWith()` beside a `format`, which threw `UnsatisfiableSchemaError`.
- `uniqueItems` arrays that can't reach `minItems` throw `UnsatisfiableSchemaError` naming `uniqueItems` instead of hanging: at once when the schema alone counts the distinct values, otherwise once many draws in a row find nothing new.
- A union of types deep inside a collection no longer takes only its first type, so deep values vary in type and unique arrays of it don't hang.
- Values are checked against their own properties only, as juniper-validator now does.
- `idn-hostname` values, and `idn-email` domains, no longer have a label with hyphens as its 3rd and 4th characters, which IDNA2008 reserves and juniper-validator rejects.
