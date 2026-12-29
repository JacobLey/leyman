# juniper-arbitrary

## 0.4.0

### Minor Changes

- 5eb9ecf: Supports fast-check 5 as well as 4: the `fast-check` peer range is now `^4.11.0 || ^5.0.0`. The floor rises from 4.9.0 to 4.11.0, the first 4.x on `pure-rand` 8, which juniper-arbitrary now depends on to probe string lengths synchronously, as fast-check 5's `sample` is asynchronous. The values generated for a given seed are the same as before.

## 0.3.3

### Patch Changes

- 1f970b9: Generating no longer throws `a.toString is not a function` now and then for a schema with `uniqueItems`, or a `const` or `enum` of objects. fast-check likes to name properties `valueOf` and `toString`, and Ajv, which checks each value, calls those when it compares two objects ([ajv#2624](https://github.com/ajv-validator/ajv/issues/2624)). Objects are now compared by their own properties alone.
- 7caebbf: Objects reach `minProperties` through `patternProperties` when nothing else is allowed: more than 3 needed used to give up after 1000 attempts. `minProperties` beyond the names that `propertyNames` allows now throws `UnsatisfiableSchemaError` when generating, where it retried forever.
- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- 7caebbf: `contains` is generated wherever a matching item can go. A tuple's own items now count, and several `contains` (from `allOf`) each get an item of their own where no single one matches them all. `tupleSchema().prefixItem(stringSchema()).contains(stringSchema())` threw `Nothing can match this schema`, though `['x']` does. Building only throws that when one `contains` can't be satisfied at all. The seeds of arrays with both `prefixItems` and `contains` give other values than before.
- Updated dependencies [611118b]
  - default-import@3.1.5

## 0.3.2

### Patch Changes

- c18a585: Optional properties nested more than four objects deep now appear. Only recursion was meant to stop a few levels deep, but every optional property stopped there, so a schema of seven nested `{ p?: ... }` objects never generated the innermost ones.
- affb114: A schema that recurses through `prefixItems`, such as `{ "prefixItems": [{ "$ref": "#" }] }`, generates values instead of throwing `UnsatisfiableSchemaError: Recursion never bottoms out`.

## 0.3.1

### Patch Changes

- 889e34f: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5285578]
- Updated dependencies [92bd7cd]
- Updated dependencies [46bec35]
  - default-import@3.1.4

## 0.3.0

### Minor Changes

- 4de8746: - Strings with no other constraint are drawn mostly from printable ASCII, with control characters and any Unicode scalar value mixed in, so punctuation such as commas and quotes turns up. A seed replays different values than before this release.

### Patch Changes

- 4de8746: - Require `fast-check` 4.9.0 or later (was `^4.0.0`), so an arbitrary made from a `pattern` can shrink a value it didn't generate.
  - Lower the `juniper` peer range to `^2.6.0`, the oldest Juniper it is tested with.
  - Throw `UnsatisfiableSchemaError` while building when a value would need more than 100,000 items, characters or properties, instead of running out of memory or failing inside fast-check.
  - An `UnsatisfiableSchemaError`'s `path` points at the part of the schema that rules out every value, e.g. `#/properties/a/properties/b/items`, rather than always at `#`.
  - Generate strings for overlapping patterns, such as `startsWith('C-')` beside a `pattern`, and for `startsWith()` or `endsWith()` beside a `format`, which threw `UnsatisfiableSchemaError`.
  - `uniqueItems` arrays that can't reach `minItems` throw `UnsatisfiableSchemaError` naming `uniqueItems` instead of hanging: at once when the schema alone counts the distinct values, otherwise once many draws in a row find nothing new.
  - A union of types deep inside a collection no longer takes only its first type, so deep values vary in type and unique arrays of it don't hang.
  - Values are checked against their own properties only, as juniper-validator now does.
  - `idn-hostname` values, and `idn-email` domains, no longer have a label with hyphens as its 3rd and 4th characters, which IDNA2008 reserves and juniper-validator rejects.
- Updated dependencies [4de8746]
  - default-import@3.1.3

## 0.2.3

### Patch Changes

- 677ed00: Generate numbers past the safe integers when a schema's bounds or `multipleOf` call for them, such as `{ type: 'integer', minimum: 2 ** 60 }` or `{ multipleOf: 1e20, minimum: 1e20 }`, instead of throwing `UnsatisfiableSchemaError`. Multiples stay exact products of the step where the bounds allow. A tiny bound next to a large step no longer produces values outside it.
- 56df079: `makeArbitrary` no longer compiles the JSON Schema meta-schemas on every call, which made each call about 3 ms slower than compiling the schema itself. Schemas the meta-schema rejects still throw the same `UnsupportedSchemaError`.
- Updated dependencies [5d33e46]
  - juniper@2.8.2

## 0.2.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
  - default-import@3.1.2
  - juniper@2.8.1

## 0.2.1

### Patch Changes

- 0f4d4d5: Generate objects that need fewer retries:
  
  - A required or declared key matching `patternProperties` takes its value from every matching pattern's schema (and its declared one), where a required key without a declaration was any JSON value before. Declared and required keys are checked against `propertyNames`: an optional one it rejects is left out, and a required one makes the schema unsatisfiable when building rather than after 1000 attempts.
  - A key declared in one `allOf` (or `anyOf`, `$ref`, dependent) schema is held to the `additionalProperties` of the others that don't cover it, so a closed branch's `additionalProperties: false` leaves out keys only other branches declare (a required one makes the schema unsatisfiable when building), and these objects no longer need checking afterwards.
  - When `minProperties` or `maxProperties` limit how many optional properties fit, how many appear is chosen within the limits first, then which, and undeclared properties only fill the room left, rather than generating objects of any size and dropping those out of range (three optional properties with `maxProperties(1)` took about 2.7 attempts per value). In those objects the number of optional properties is now spread about evenly over what the limits allow, where each was included on its own before. Objects whose optional properties all fit are generated as before. More required properties than `maxProperties` allows now throws `UnsatisfiableSchemaError` when building.
- 3f4e6ac: A `$ref` to an embedded `$id` or an `$anchor` is now resolved the way JSON Schema 2020-12 does, against the base URI it sits in, so its values are generated from the schema it refers to. It used to generate any JSON value and reject the ones that didn't match (about 3 tries per value for a `$ref` to a number). A `$dynamicRef` is still left to the validator.
- 181c4ac: A URI, IRI, URI template or reference, email address, hostname, or JSON pointer (plain or relative) with a `minLength` is now lengthened to a length picked between its bounds, in its fragment, local part, labels or a new segment, rather than generated at a size and rejected when it fell short. A `uri` of 30 to 40 characters took about 4 tries per value, now 1. `byte` is drawn directly at the lengths of whole base64 groups between the bounds. With a `maxLength`, the fast-check sizes are weighted by how often their values fit, so a size that rarely does is rarely drawn. Unbounded formats generate the same values as before.
- 7b7298f: Building the first arbitrary with a plain string now takes about 20 ms instead of half a second. Strings were generated with fast-check's `binary` unit, which builds a lookup of all 1.1 million code points the first time it is used; juniper-arbitrary now uses its own unit that generates and shrinks the same values without one.
- 1f700a3: A string with a `format` or `pattern` and a `minLength` or `maxLength` is now generated at the fast-check sizes whose values fit the bounds, rather than only the default size. A long `minLength` (an `email` of at least 200 characters, a `pattern` of at least 60) used to throw `UnsatisfiableSchemaError` although the schema has values, and a short `maxLength` rejected most values before finding one (an `email` of at most 12 characters is about 7× faster).

## 0.2.0

### Minor Changes

- 8461cca: Supports Node.js 22.13 and later: `engines.node` is now `>=22.13.0`, down from `>=24`, the oldest version ESLint supports: juniper and generated-signature have it as an optional peer dependency, for their ESLint rules, and juniper-arbitrary and juniper-validator follow juniper.

### Patch Changes

- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - juniper@2.7.0
  - default-import@3.1.0

## 0.1.0

### Minor Changes

- 19f95d8: First release: `makeArbitrary(schema)` creates a fast-check arbitrary of the values a Juniper schema accepts.

### Patch Changes

- Updated dependencies [79049ed]
- Updated dependencies [8985da9]
- Updated dependencies [9662f1f]
- Updated dependencies [09afd62]
  - juniper@2.6.0
