# juniper-validator

## 0.8.2

### Patch Changes

- 1687477: `uniqueItems`, and `const` and `enum` with an object value, no longer throw a `TypeError` for a value with a property named `valueOf` or `toString`, such as the body `[{"valueOf":1},{"valueOf":1}]`. Any client could send one. Two equal objects with an object under `constructor` are now taken as equal too, so `uniqueItems` rejects them. This is a bug of Ajv's ([ajv#2624](https://github.com/ajv-validator/ajv/issues/2624)), so objects are now compared by a function of this package's own. Modules from `standaloneModule` get it from `juniper-validator/standalone`, without being generated again.
- 08ad5b0: Juniper metadata may have any name, such as `my key` or `constructor`. Those that Ajv doesn't take as the name of a keyword of your own threw an error (`Keyword my key has invalid name`).
- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- eba7dbd: With Ajv's `code.source` or `code.process` option, `makeValidator` throws for an `$id` holding `*/`. Ajv writes the `$id` into a comment of the code it runs, which `*/` would end, so the rest ran as code. `standaloneModule` already threw for one. It also takes a schema with an array of more than about 120,000 values now, such as a long `enum`, where it threw a `RangeError`.
- c6ffeeb: `validate` and `assert` no longer throw a `TypeError` when an issue is inside a value that Ajv then replaced or removed. With `coerceTypes: 'array'`, a `oneOf` of an array of numbers, a string and `null` did so for `['']`. With `removeAdditional` and `allErrors`, so did an `allOf` where one part fails inside a property that another removes. The issue's path still says where the value was.
- caaddd0: The `idn-hostname` and `idn-email` formats reject an A-label (`xn--…`) over 63 characters before decoding it. Decoding takes time by the square of the length, so one of 90 kB took about 3 seconds.
- Updated dependencies [611118b]
  - default-import@3.1.5

## 0.8.1

### Patch Changes

- a493b9b: `makeValidator` throws for an `$async` schema, as `standaloneModule` already did. Ajv validates one asynchronously, returning a Promise, so `is()` returned `true` for any value (the Promise is truthy) and a failed validation went unhandled. `standaloneModule`'s error for one now says so too, rather than naming the Ajv helper its code needs.
- 14785de: A format passed in Ajv's `formats` option replaces a built-in one of the same name, as it does in Ajv. The formats of ajv-formats, `iri` and `iri-reference` were added after the caller's, so `formats: { date: /^\d{8}$/ }` was silently ignored and `date` still meant RFC 3339's full-date. This applies to `makeValidator` and `standaloneModule` alike.
- b4c2335: The README typed `makeValidator`'s options as `AjvOptions`, which isn't exported, and now names the exported `ValidatorOptions`. It also says how `coerceTypes`, `useDefaults` and `removeAdditional` change the value: `validate` returns the coerced value, while `is` and `assert` reject a value that only matches once coerced.
- 430bdb3: The README's `.validate` example narrows with `'issues' in result`, which doesn't narrow a Standard Schema result (its success type declares `issues?: undefined`), so it now checks `if (result.issues)`.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5285578]
- Updated dependencies [ff0cbcc]
- Updated dependencies [92bd7cd]
- Updated dependencies [0ed64be]
- Updated dependencies [46bec35]
  - default-import@3.1.4
  - punycode-esm@2.1.3

## 0.8.0

### Minor Changes

- 1dd48dc: Add `standaloneModule({ schemas, typesFrom?, ajv? })`, which generates the source of a module of pre-built validators at build time with Ajv's standalone code, and its declarations, typed by the schemas. Runtime imports that module instead of compiling with Ajv, so it loads in a fraction of the time and runs where `new Function` isn't allowed. Each schema is compiled on its own, as `makeValidator` compiles it, so each export is a `JuniperValidator` with the same results, issues and `assert` messages as `makeValidator`'s for that schema, and schemas in one module don't see each other. Generated code imports only the new `juniper-validator/standalone` entry point (and `juniper-validator/idn` when its formats are passed), which holds `fromStandalone` and the runtime helpers it needs, and never loads Ajv's compiler or Juniper. The output is the same whatever order the schemas are given in. A format that is a function or an object (other than `idnFormats`), a keyword with a `validate` or `compile` function, Ajv code options the generator sets itself, the `$comment` option and `$async` schemas throw, since generated code can't hold them, and so do a schema that isn't an object, an `$id` holding `*/` and a `__proto__` key in a schema, including the schemas of Ajv's `schemas` option. With `typesFrom`, each export is typed by that module's export of the same name, and by `never` when it can't be resolved. `ValidatorOptions`, the type of `makeValidator`'s options, is exported too.

### Patch Changes

- 960e664: With Ajv's `coerceTypes` option, `validate()` returns the coerced value when the value itself is coerced: `validate('10')` against a number schema returns `10`, not `'10'`, and with `coerceTypes: 'array'`, `validate('a')` returns `['a']`. `is()` and `assert()` can't replace the value they're given, so they no longer accept a value that only matches once coerced: `is('10')` returns `false`, and `assert('10')` throws, pointing to `validate()`. Values inside an object or array were already coerced in place, and still are.
- a04a562: `makeValidator` throws for a `__proto__` key that Ajv would handle differently from what the schema says. Ajv skips a `__proto__` key in `properties`, `patternProperties` and `dependencies`, so a schema for a property named `__proto__` was never checked. With `useDefaults`, a property's `default` holding a `__proto__` key inserted a value whose prototype was set instead of a property (ajv-validator/ajv#2679). Both apply to every schema Ajv compiles for the validator, including each one a `$ref` reaches. A `__proto__` key anywhere else, such as in a `const`, an `enum`, an annotation or `dependentRequired`, validates correctly and is still accepted.

## 0.7.0

### Minor Changes

- 4de8746: - Validate the `iri` and `iri-reference` formats by RFC 3987. A schema using them was rejected as having an unknown format.
  - Validate the `idn-hostname` and `idn-email` formats by IDNA2008 and RFC 6531. Their tables are about 14 kB gzipped, so they're opt-in: `makeValidator(schema, { formats: idnFormats })`, with `idnFormats` from `juniper-validator/idn`.

### Patch Changes

- 4de8746: - Check only an object's own properties (Ajv's `ownProperties` is on by default), so `{}` no longer fails `properties: { constructor: ... }`. Pass `ownProperties: false` for the old behaviour.
  - Accept a property in `properties` that a `patternProperties` pattern also matches, and a `required` property `properties` doesn't name. Pass `allowMatchingProperties: false` or `strictRequired: true` to restore those checks.
  - The strict mode errors still on now say what to change.
  - Lower the `juniper` peer range to `^2.4.0`, the oldest Juniper it is tested with.
- Updated dependencies [4de8746]
  - default-import@3.1.3

## 0.6.2

### Patch Changes

- 2da2f30: `assert` names what failed: its error message lists each issue `validate` returns, one per line as `<path>: <message>`, with the path as a JSON Pointer (`(root)` for the value itself). It was only `Value does not match schema`, with the details in `cause`, which still holds Ajv's error objects.
- Updated dependencies [5d33e46]
  - juniper@2.8.2

## 0.6.1

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
  - default-import@3.1.2
  - juniper@2.8.1

## 0.6.0

### Minor Changes

- 8461cca: Supports Node.js 22.13 and later: `engines.node` is now `>=22.13.0`, down from `>=24`, the oldest version ESLint supports: juniper and generated-signature have it as an optional peer dependency, for their ESLint rules, and juniper-arbitrary and juniper-validator follow juniper.

### Patch Changes

- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - juniper@2.7.0
  - default-import@3.1.0

## 0.5.2

### Patch Changes

- add6a12: Document `validateSchema: false` for building many validators at startup.
- Updated dependencies [79049ed]
- Updated dependencies [8985da9]
- Updated dependencies [9662f1f]
- Updated dependencies [09afd62]
  - juniper@2.6.0

## 0.5.1

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 3bb3727: Fix the README example so it compiles: `assert` only narrows on a validator annotated with `JuniperValidator<T>` or `AssertionType`. Also document the peer dependency, Ajv's first-error behaviour and the Standard JSON Schema targets.
- Updated dependencies [7e4c3b2]
- Updated dependencies [1fab8f0]
- Updated dependencies [d1827b1]
- Updated dependencies [07bbb23]
- Updated dependencies [a3be118]
  - juniper@2.5.0
  - default-import@3.0.2

## 0.5.0

### Minor Changes

- 837ee0a: An issue for an extra property (`additionalProperties: false` or `unevaluatedProperties: false`) now has its `path` at that property, like missing properties, rather than at the object.

### Patch Changes

- 99aae1e: `makeValidator()` no longer throws on open tuples (`arraySchema().prefixItem(...)`). Ajv's `strictTuples` check is now off by default, since it rejects them; pass `strictTuples: true` to turn it back on. Every other strict mode check still applies.
- Updated dependencies [d0f37c4]
- Updated dependencies [9b900a2]
- Updated dependencies [acb9ae5]
- Updated dependencies [23a254b]
- Updated dependencies [a0d3c5e]
- Updated dependencies [c7c3599]
- Updated dependencies [b373765]
- Updated dependencies [27e43a1]
- Updated dependencies [052a681]
  - juniper@2.4.1

## 0.4.0

### Minor Changes

- c95506c: Ajv's `discriminator` option is on by default, so Juniper's discriminated unions validate. Pass `discriminator: false` to turn it off.

### Patch Changes

- Updated dependencies [f4e6b21]
- Updated dependencies [3b797de]
- Updated dependencies [4598bf8]
- Updated dependencies [b56e9c4]
  - juniper@2.4.0

## 0.3.0

### Minor Changes

- 2f23848: Fill each issue's Standard Schema `path`, so libraries that show errors next to a field can place them. It is read from Ajv's `instancePath`, with array indices as numbers, and an issue for a missing property (`required` or `dependentRequired`) is placed at that property.
  
  `jsPropertySyntax` is no longer accepted in `makeValidator`'s options, so `instancePath` is always a JSON Pointer. The option is deprecated by Ajv.
- ab93f0e: Implement Standard JSON Schema on validators, so libraries that need both a JSON Schema and a validator can take one object. `validator['~standard'].jsonSchema` is the Juniper schema's, or, for a validator made from a rendered JSON Schema object, returns that object for the `draft-2020-12` target.

### Patch Changes

- 753e513: With Ajv's `messages: false`, `validate()` returned no issues for an invalid value, as issues without a message were left out. Each now gets a message naming its keyword, like `must pass "type" keyword validation`.
- 0461679: Accept schemas with `.metadata()` keywords, which strict mode rejected as unknown. They're registered with Ajv as annotations. Unknown keywords in a rendered JSON Schema object are still rejected.
- Updated dependencies [e0f1654]
  - juniper@2.2.1

## 0.2.1

### Patch Changes

- 9562c45: Remove the unused `escape-string-regexp` dependency.
- Updated dependencies [1957cf8]
- Updated dependencies [d46a4d2]
  - juniper@2.2.0

## 0.2.0

### Minor Changes

- 154d9b2: Validate standard formats (`email`, `uuid`, `date-time`, ...) with ajv-formats. Schemas using them previously failed to compile under Ajv's strict mode.

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [154d9b2]
- Updated dependencies [f8f3040]
- Updated dependencies [6e1b3d8]
- Updated dependencies [8d4d541]
- Updated dependencies [15f5262]
- Updated dependencies [ac478a2]
  - juniper@2.1.0
  - default-import@3.0.1

## 0.1.0

### Minor Changes

- 48e4571: Require juniper 2 as a peer dependency

### Patch Changes

- d327056: Swap internal validations to use juniper-validator
- 2ae16b8: Update READMEs to be more agent friendly
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
- Updated dependencies [935f6ae]
  - juniper@2.0.0
