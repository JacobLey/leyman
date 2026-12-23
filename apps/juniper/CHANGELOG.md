# juniper

## 2.11.0

### Minor Changes

- df31f19: `enumSchema({ enum: ['a', 'b'] })` is typed `'a' | 'b'` without `as const`, as are the values passed to `enum()` and `enums()`. They were typed `string`. Types only narrow, and `as const` still works. A variable declared as a `string[]` is still typed `string`.
- 130368c: Add `propertyNames` to `ObjectSchema`, as a method and a constructor parameter: a schema of strings that every property's name must match. It doesn't change the type. OpenAPI 3.0 has no such keyword, so it is left out there.

### Patch Changes

- 1352b39: A nullable schema combined with a recursive definition that accepts `null` accepts it too. `objectSchema().nullable().allOf(defineRecursive<T | null>(...))` was typed nullable, but its `type` left `null` out. Serializing deeply nested `oneOf` and `if` no longer doubles the work at each level.
- 7990397: Clearing a keyword of a referenced schema no longer writes an invalid or meaningless one beside the `$ref`, such as `title: null`, `format: null` or `maxLength: 1e308`.
  
  - For a definition (`define`), clearing an annotation (`title(null)`, `description(null)`, `default()`) writes the schema inline without it.
  - After `.ref(path)`, clearing a keyword JSON Schema has no empty value for makes `toJSON()` throw, since nothing beside a `$ref` can take back what the referenced schema has. Clear it before calling `ref`, or reference a schema without it. Values such as `minLength: 0` and `deprecated: false` are still written.
- 3e30fd0: Serializing for OpenAPI 3.0 throws when a definition has a name it doesn't allow for a component, such as `define('A b')`. The document was written anyway, and was invalid. Imported schemas were already checked. OpenAPI 3.0 allows letters, digits, `.`, `-` and `_`.
- e9642f5: Types that were lost between calls are kept:
  
  - An array or tuple keeps the type of its `allOf`, `anyOf`, `oneOf` and `if` after `.nullable()`, `.not()` and `.items()`. `arraySchema().allOf(numbers).nullable()` was typed `any[] | null`.
  - A schema stays one builder after `.not(x)` where `x` had `null` excluded itself. It was typed as a union of two, so methods such as `.required()` didn't compile.
- d5ec540: Compositions keep their meaning beside an `allOf` that references a definition or closes an object. A second pattern, multiple, `not`, `anyOf` or condition is written into an existing `allOf` entry to keep the output short, and in two cases that changed what the schema accepts. In OpenAPI 3.0 the entry could be a `$ref`, which ignores the keywords beside it, so the constraint was lost. In 2020-12 it could hold `unevaluatedProperties: false` or `unevaluatedItems: false`, which then allowed what the condition's schemas describe. Both now get an entry of their own, so output changes for these schemas.
- f70904d: `serializeSpec` keeps instances of classes in the document as they are, such as a `Date` in an extension. They became `{}`.
- 9e1eba2: `default` given to a constructor no longer narrows the schema's type to that one value. `stringSchema({ default: 'abc' })` is typed `string`, not `'abc'`, and `numberSchema({ default: 20 })` is `number`, matching what they accept. The JSON Schema is unchanged. A type that relied on the narrowing gets wider: use `enumSchema`, or a type argument such as `stringSchema<'a' | 'b'>(...)`, for a literal type.
- d06bf4a: OpenAPI 3.0 output keeps its promise to accept at least what the 2020-12 schema does when a keyword 3.0 lacks is used inside `not`, `if` or `oneOf`. Dropping the keyword there made the schema stricter: `objectSchema().not(objectSchema().patternProperties('^x-', ...))` became `not: {}`, which rejects everything. Such a `not` is now left out, as is the `then` of such an `if` (its `else` stays), and a `oneOf` whose branches could then overlap becomes an `anyOf`. Output changes only for these schemas.
- f55f74e: `enumSchema()` without values renders as `{ not: {} }`, which nothing matches, as it already did for OpenAPI 3.0. It was `{ enum: [] }`, which Ajv refuses to compile.
- 1a96250: A schema copies the objects and arrays it is given: `enum`, `default`, `example(s)`, `metadata`, and the `{ value, exclusive }` form of `minimum` and `maximum`. Changing one afterwards, such as pushing to the array passed to `enumSchema`, changed the schema.
- 52f62cb: The ESLint rule `juniper/top-level-schema` also reports `importedSchema()`, `standardSchema()` and `ImportedSchema.create()` inside functions. Each call copies the document and rewrites its references.
- e03c6e2: A schema derived from a definition (`define`) by dropping a constraint is written inline, as documented. It was written as a `$ref` to the definition, which still had the constraint: `User.partial()` kept every property required, and `User.omit([...])` with every property named kept them all. So did OpenAPI 3.0 output that stopped accepting `null` with `.not(nullSchema())`. Committed output changes for such schemas.
  
  The same change after `.ref(path)` can't be written beside the `$ref`, whose neighbours can only add constraints, so `toJSON()` throws and names the keywords. It returned the bare `$ref` before.
- 29fffc5: In OpenAPI 3.0 output, a nullable object with `dependentSchemas` accepts `null`. When the dependent schema was a definition, `null` was rejected, because the check for the property's absence never applied to it. The check now has `type: 'object'` when the schema is nullable, so output changes for those schemas.
- 19f2d1e: An object property named `__proto__` is written to the schema. It was left out of `properties` (and `patternProperties` and `dependentSchemas`) while `required` still named it. Ajv skips a property of that name, so check it separately if you accept one.
- eb8a8f5: Setting `dependentRequired`, `dependentSchemas` or `patternProperties` twice for the same key applies both, as the schema's type already said and as `extend` does. Only the last one was kept: `.dependentRequired('a', ['b']).dependentRequired('a', ['c'])` was typed to need `b` and `c`, but the schema only required `c`. Required properties are joined, and a second schema for a key goes in an `allOf`. Output changes, and accepts less, where a key was set twice.
- d138b73: The README fits on npm, which showed only its first 65,536 characters and so cut the last schemas, the ESLint rule and the comparison. It is now a short guide, and the full reference is on the [docs site](https://jacobley.github.io/leyman/packages/juniper/).
- fd1f46b: The type of an object, array or tuple schema with an `if` that has only a `then`, or only an `else`, treats the branch left out as allowing anything the schema does, `null` included. `objectSchema().nullable().if(x, { then })` was typed as never `null`, though the schema accepts it, and a tuple's type kept only the branch that was given. The JSON Schema is unchanged.
- 990f7f7: `arraySchema(tupleSchema()...)` and `new ArraySchema(tupleSchema()...)` have the right type, e.g. `[number, string][]`. It was `never`, so an object with such a property couldn't be assigned, and `.nullable()` on it didn't compile. Passing the tuple as `arraySchema({ items })` was right already. The JSON Schema is unchanged.
- a8a2616: Fix the README's examples, which failed when run by Node.js as TypeScript because they imported `SchemaType` without `type`.

## 2.10.2

### Patch Changes

- acdb121: README and WHY: link to the new [comparison page](https://jacobley.github.io/leyman/packages/juniper/comparison), which builds the same schemas with Juniper, TypeBox, Zod and Valibot every night and checks what each emits, what each infers, and which schema mistakes fail to compile. What the report doesn't cover stays in the WHY file, with the versions inspected.

## 2.10.1

### Patch Changes

- c591f15: The README lists `NestableSchema` among the helper types, and says that Juniper's runtime errors are plain `Error`s, apart from the `RangeError` for a numeric keyword out of range.
- 17aae4d: The README's constructor example chained `==` between three schemas, which doesn't compile, and now lists them as three statements. The `top-level-schema` rule example declared `handler` twice, and now names them `badHandler` and `goodHandler`.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 2.10.0

### Minor Changes

- 06df311: Add `standardSchema(source, name, options?)` and `importedSchema<T>(document, name)`, which use a schema from another library (Zod and anything else implementing Standard JSON Schema, or a plain draft 2020-12 document such as TypeBox's) inside Juniper schemas. Every schema the document references is hoisted into a definition named after the import and its `$ref`s are rewritten, so recursive and `$id`-relative references keep working once nested, including through `components()` and a custom `definitionsPath`. A reference that can't be kept correct throws, naming its JSON Pointer.

### Patch Changes

- 8a761cf: Calling a `customSchema` method typed `never` (such as `description()`) through a cast throws, instead of returning a schema that has lost the given JSON.

## 2.9.0

### Minor Changes

- 4de8746: - Declare Standard Schema `types` on every schema's `['~standard']`, so `StandardJSONSchemaV1.InferInput` and `InferOutput` give the schema's type. A schema passed where one of a different type is expected now fails to compile.
  - `.metadata()` rejects every JSON Schema keyword (2020-12, earlier drafts' `definitions`, `dependencies` and others, and OpenAPI's `discriminator`) at compile time and by throwing. Use a key that isn't a keyword, e.g. `x-contains`. `$comment` is still allowed.

### Patch Changes

- 4de8746: - Lower the optional `eslint` peer range to `^10.0.0`, the oldest ESLint 10 its rules are tested with.
  - Numeric keywords throw a `RangeError` naming the keyword for a value JSON Schema disallows: `multipleOf` takes a finite number above 0, bounds a finite number, and length and count keywords a non-negative integer. `maximum(Infinity)` and `minimum(-Infinity)` still set no limit.
  - A nullable schema stays nullable when parts of its `allOf`, `anyOf`, `oneOf`, `not` or `if` accept `null` untyped (`nullSchema()`, an `enumSchema()` with `null`, `mergeSchema()`, `customSchema()`). A nullable `nullSchema()` no longer repeats `null` in `type`.
  - A nullable reference is emitted as `anyOf` the `$ref` and `null` in OpenAPI 3.0, rather than `nullable` beside `allOf`, and so is a `.ref(path)` that is only made nullable in JSON Schema 2020-12.

## 2.8.3

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 2.8.2

### Patch Changes

- 5d33e46: A definition's `$ref` escapes its name as a JSON Pointer URI fragment (RFC 6901 §6): `~` is `~0`, `/` is `~1`, and characters a URI fragment can't hold are percent-encoded. `.define('a/b')` used to emit `#/$defs/a/b`, which no validator resolves to `$defs["a/b"]`; it is now `#/$defs/a~1b`. `serializeSpec` recognizes such a definition placed under its own name in `components.schemas`.

## 2.8.1

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 2.8.0

### Minor Changes

- ee0b74b: Update dependencies: @tanstack/react-query@5.105.0, eslint@10.14.0, globals@17.13.0, @typescript-eslint/eslint-plugin@8.72.1, @typescript-eslint/parser@8.72.1, @typescript-eslint/utils@8.72.1, eslint-plugin-regexp@3.3.2.

## 2.7.0

### Minor Changes

- 8461cca: Supports Node.js 22.13 and later: `engines.node` is now `>=22.13.0`, down from `>=24`, the oldest version ESLint supports: juniper and generated-signature have it as an optional peer dependency, for their ESLint rules, and juniper-arbitrary and juniper-validator follow juniper.

## 2.6.0

### Minor Changes

- 8985da9: Include the types of `properties` and `patternProperties` in the index signature from a typed `additionalProperties`. `{ properties: { a: stringSchema() }, additionalProperties: numberSchema() }` was `{ a?: string } & Record<string, number>`, which no object with `a` could satisfy and read `a` as `never`. It now accepts what the schema accepts, and undeclared keys read as `number | string`.
- 09afd62: Type prefix items beyond `minItems` as optional, since the schema accepts arrays without them: `arraySchema(stringSchema()).prefixItem(numberSchema())` is now `[number?, ...string[]]`, not `[number, ...string[]]`, which claimed a first item that `[]` doesn't have. Nothing changes at runtime, or for `tupleSchema()`.
  
  To migrate, add `.minItems(n)` where the items must exist, which makes the schema enforce what the type promised. To keep the old type without changing what validates, use `.cast<[number, ...string[]]>()`.

### Patch Changes

- 79049ed: Serialize a definition once per document however many schemas derive from it, so `user.description('x')` used many times no longer serializes `user` each time.
  
  Fix two comparisons: a schema derived from a definition with `[]` in place of `{}` (e.g. in metadata) now keeps the difference rather than dropping it, and `serializeSpec` accepts an existing `components.schemas` entry equal to a definition whatever its key order, where it threw "has a different schema".
- 9662f1f: Fix `toJSON({ openApi30: true })` rejecting keys that `patternProperties` allows. OpenAPI 3.0 has no such keyword, so it was dropped while `additionalProperties` stayed, leaving `additionalProperties: false` to reject every key the pattern covers. `additionalProperties` now also allows the pattern schemas' values, the way a tuple becomes an array of any of its items.

## 2.5.0

### Minor Changes

- 07bbb23: Support the `draft-07` target of Standard JSON Schema (`schema['~standard'].jsonSchema.input({ target: 'draft-07' })`), which libraries such as the AI SDK, Mastra and TanStack AI request for tool schemas. Keywords are rewritten to their exact draft-07 forms, and a schema with none (such as one using `maxContains`) throws.

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 1fab8f0: - The published type declarations type-check with `skipLibCheck: false`.
  - `required`, `dependentRequired`, `examples`, `anyOf` and `oneOf` accept `readonly` arrays, so `as const` variables work.
  - New `NestableSchema<T>` type: annotate a schema with it, and it can still be passed to `properties`, `arraySchema` and other builders.
- d1827b1: Document the type traps in the README and JSDoc: enum values need `as const`, `required` must be an inline array, `Schema<T>` cannot be nested in builders, and `EnumSchema` has no `nullable()`. Also document `isSchema`, the tuple builder and Ajv's strict `format` error.

## 2.4.4

### Patch Changes

- ea484ef: The ESLint rule's documentation link points at the docs site's new address, under `/packages/`. The old address redirects there.

## 2.4.3

### Patch Changes

- 7e0bca5: An empty `title`, `description`, `format`, `contentEncoding` or `contentMediaType` is kept in the generated schema, as is an empty `id` passed to `toJSON()`, rather than dropped. `null` is what removes one.

## 2.4.2

### Patch Changes

- a5157a4: Type the `if`, `then` and `else` keywords of `JsonSchema` as `JsonSchema<unknown>`, not `JsonSchema<any>`, so reading them no longer opts out of type checking.

## 2.4.1

### Patch Changes

- d0f37c4: `customSchema()` deep-copies its schema when created and in `toJSON()`, so changing the object you passed in, or its output, no longer changes the schema.
- 9b900a2: Serializing a schema serializes each definition (`.define()`) once, rather than once per path to it. Definitions nested in definitions doubled the time for each level, and more when shared: ten levels of definitions that each use the one below twice took seconds to serialize, and now take under a millisecond. The output is unchanged.
- acb9ae5: An empty `pattern` no longer drops the patterns added after it.
- 23a254b: `juniper/top-level-schema` no longer reports schemas built in a function that's called immediately at module scope, like `const a = (() => objectSchema())();`, since it runs once.
- a0d3c5e: Integer `multipleOf` values are no longer merged into an inexact least common multiple when it would be above `Number.MAX_SAFE_INTEGER`. They are kept separate in `allOf`, like non-integer values.
- c7c3599: With `openApi30`, an array schema without `items` now outputs `items: {}`, since OpenAPI 3.0 requires `items` whenever `type` is `array`. It accepts the same values as before.
- b373765: With `openApi30`, string schemas no longer output `contentEncoding` or `contentMediaType`, which OpenAPI 3.0 does not define. Use `format('byte')` or `format('binary')` for OpenAPI 3.0.
- 27e43a1: With `openApi30`, an enum schema with no values outputs `not: {}` instead of `enum: []`, which OpenAPI 3.0 does not allow. Both match nothing.
- 052a681: Modifying the JSON from `toJSON()` or `components()` no longer modifies the schema. `examples`, `dependentRequired`, metadata and `default` objects were the schema's own, so pushing to `toJSON().examples` added an example to every later `toJSON()`. The output's plain objects and arrays are now copies (other values, like a class instance in metadata, are kept as is).

## 2.4.0

### Minor Changes

- f4e6b21: `ObjectSchema.oneOf(schemas, { discriminator })` declares a discriminated union. Every branch must require the property as a single, unique string value (checked at compile time), and the output gets OpenAPI's `discriminator` keyword.
- 3b797de: New `juniper/eslint` entry point with a `juniper/top-level-schema` rule, reporting schemas built inside functions or class instance fields instead of once at module scope. `eslint` is an optional peer dependency, and importing `juniper` never loads the plugin.
- 4598bf8: `toJSON({ openApi30: true })` and `components(schemas, { openApi30: true })` return the new `OpenApi30JsonSchema` type, with no boolean sub-schemas and a single `type`, so the output assigns to OpenAPI libraries' 3.0 schema types (e.g. openapi3-ts's `oas30.SchemaObject`) without a cast. Other output is still a `JsonSchema`.
- b56e9c4: New `serializeSpec(spec, options?)` serializes every Juniper schema in an OpenAPI document and fills `components.schemas` with every definition they use, so no schema has to be listed for `components()`. The dialect follows the document's `openapi` version.

## 2.3.0

### Minor Changes

- 3b3d68b: `minItems` up to 3 is now part of an array's type: `arraySchema(stringSchema()).minItems(1)` is `[string, ...string[]]` rather than `string[]`. Building an array with fewer items than the schema allows is now a type error, as it already was a validation error. Prefix items count towards `minItems`. Larger values, or a `number` variable, leave the type as an array.
  
  This is a type fix: every value the schema accepts is still assignable. Code that builds such arrays may need to narrow them first, e.g. with `(array): array is [T, ...T[]] => array.length > 0`, as a length check alone does not narrow an array.
- 2b86149: Add `.not(nullSchema())` to make a nullable schema non-nullable. It removes `null` from the type, and from the JSON Schema: `type: ['string', 'null']` becomes `type: 'string'`, or `not: { type: 'null' }` is emitted where there is no `type` (as on `mergeSchema()`). It is available on nullable string, number, object, array and tuple schemas, and on merge schemas. Previously the only way to remove `null` was `.not(stringSchema().nullable())`, which also rejects every string, so its JSON Schema accepted nothing.

### Patch Changes

- c76e471: Fix the README's Ajv example to import `{ Ajv2020 }`, which type-checks under NodeNext, and compile in strict mode. Note that `format` is emitted unchecked, so schemas using it need a validator that supports the formats they use.

## 2.2.1

### Patch Changes

- e0f1654: Correct the README and WHY-JUNIPER.md comparisons with TypeBox, Zod and other alternatives, document Standard JSON Schema support (`['~standard']`), and note which keywords OpenAPI 3.0 output drops.

## 2.2.0

### Minor Changes

- 1957cf8: Object types inferred by `SchemaType` (and by `mergeSchema`'s `allOf`, `anyOf`, `oneOf` and `if`) are now flattened into a single object type, so editors show `{ foo: string; bar?: number }` instead of `Partial<{ ... }> & Required<Pick<{ ... }, 'foo'>>`. Combined schemas show as a union of flat objects.
  
  The types are equivalent to before: properties, optional modifiers and index signatures are unchanged, and values that were assignable still are. Only exact type assertions (e.g. `expect-type`'s `toEqualTypeOf`) see the new shapes. `EmptyObject` now displays by name.

### Patch Changes

- d46a4d2: `multipleOf` values above `Number.MAX_SAFE_INTEGER` are kept as separate `allOf` entries, rather than merged with integer multiples into a least common multiple that a number can't represent exactly.

## 2.1.0

### Minor Changes

- 154d9b2: Add `schema.define(name)` for reusable definitions. A defined schema is emitted as a `$ref` wherever it is used, and `toJSON()` adds every definition it references to `$defs`, so references never point at a missing definition. Derived schemas keep the reference for annotations and `nullable()`, and are emitted inline otherwise. Add `components(schemas, options)` to collect definitions for OpenAPI's `components.schemas`, and a `definitionsPath` option to `toJSON`.
  
  Add `defineRecursive<T>(name, self => schema)` for schemas that reference themselves, such as trees or comment threads. The type is declared explicitly and the built schema is checked against it. `self` is emitted as a `$ref` to the definition, and supports `nullable()` and annotations.
  
  Fixes:
  - A `.ref()` schema nested inside another schema (e.g. as a property) threw `this.getDefaultValues is not a function` when serialized.
  - OpenAPI 3.0 output used `true`/`false` as property schemas, which OpenAPI 3.0 does not allow. They are now `{}` and `{ not: {} }`.
  
  `JsonSchema['type']` is now typed as the JSON Schema type names (exported as `JsonSchemaType`) rather than `string`.
- f8f3040: Add `ObjectSchema.extend(schema)` to add the properties and `required` of another object schema. Duplicate properties are rejected, and `additionalProperties` applies to the combined properties, so a closed object stays closed.
  
  `required()` with no keys marks every property as required, the inverse of `partial()`.
  
  `StringSchema.format` autocompletes the formats defined by JSON Schema and OpenAPI 3.0 (exported as `KnownFormat`), and still accepts any string.
  
  `$defs` and `components()` are sorted by name, so output no longer depends on the order definitions are used in.
- 6e1b3d8: Add `pick`, `omit` and `partial` to `ObjectSchema`, to derive variants of an object schema (such as create, update and response shapes) with matching types. Keys are checked against the schema's properties.

### Patch Changes

- 8d4d541: Type errors now say what is wrong: `properties()` names a property that is already defined, `items()`/`contains()` say they are already set, and `metadata()` names a reserved JSON Schema keyword. Previously these read as `Expected 2 arguments, but got 1` or `not assignable to '[never]'`.
- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- ac478a2: Make the package easier to find and evaluate: a clearer npm description and keywords, and a README that opens with highlights and how it compares to alternatives.

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly
- 935f6ae: Update typing to remove unnecessary generic

## 1.2.5

### Patch Changes

- f51f869: Import Ajv2020 directly instead of parsing default export
- 9694f33: Bump dependencies

## 1.2.4

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 1.2.3

### Patch Changes

- 066d66b: Cast schemas comply fully with schema type
- 32f4953: Update TS assertions
- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 1.2.2

### Patch Changes

- e718f38: Update dependencies
- a7248af: Use consistent record type

## 1.2.1

### Patch Changes

- bcd9e61: Bump dependencies
- 1387a8c: Bump sonarjs eslint and fix/ignore issues

## 1.2.0

### Minor Changes

- 1489f68: Enforce reserved words at runtime

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- ff72123: Bump typescript eslint, apply/ignore rules

## 1.1.12

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 1.1.11

### Patch Changes

- 3dc29d2: Update JSDoc
- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
