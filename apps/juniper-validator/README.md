<div style="text-align:center">

# Juniper Validator

Validate data against a [Juniper](https://www.npmjs.com/package/juniper) schema and narrow it to the schema's type. Works with any library that accepts Standard Schema.

[![npm package](https://badge.fury.io/js/juniper-validator.svg)](https://www.npmjs.com/package/juniper-validator)
[![License](https://img.shields.io/npm/l/juniper-validator.svg)](https://github.com/JacobLey/leyman/blob/main/apps/juniper-validator/LICENSE)

</div>

Juniper builds JSON Schemas and infers their TypeScript types, but it doesn't validate data. `juniper-validator` compiles a Juniper schema with [Ajv](https://ajv.js.org/) and returns a validator typed by that schema. `is()` and `assert()` narrow an `unknown` value to the schema's type, and `validate()` returns the issues when the value doesn't match.

The validator implements [Standard Schema](https://standardschema.dev/), so libraries that accept standard validators (form libraries, OpenAPI tooling and so on) can use it directly. Ajv runs in strict mode, with the options Juniper's output needs already set. Standard formats like `email`, `uuid` and `date-time` are checked with [ajv-formats](https://www.npmjs.com/package/ajv-formats), and so are `iri` and `iri-reference`, which it lacks, against RFC 3987's grammar. `idn-hostname` and `idn-email` are opt-in, from [`juniper-validator/idn`](#idn-formats). A plain JSON Schema object, such as one loaded from a file, works too.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/juniper-validator/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [makeValidator](#makevalidatorschema-options)
  - [JuniperValidator](#junipervalidatort)
  - [standaloneModule](#standalonemoduleparams)
  - [Utility Types](#utility-types)
- [IDN formats](#idn-formats)
- [Pre-built validators](#pre-built-validators)
- [Also See](#also-see)

## Install

```sh
npm i juniper juniper-validator
```

`juniper` is a required peer dependency (`^2.4.0`). Requires Node.js 22.13 or later. `ajv`, `ajv-formats` and `punycode-esm` are installed with this package. Only [`juniper-validator/idn`](#idn-formats) uses `punycode-esm`.

## Example

<!-- twoslash
declare const value: unknown;
-->
```ts
import { mergeSchema, numberSchema, stringSchema, type SchemaType } from 'juniper';
import { makeValidator, type JuniperValidator } from 'juniper-validator';

const schema = mergeSchema().anyOf([
    numberSchema().exclusiveMinimum(2).maximum(13),
    stringSchema().contains('foo').endsWith('bar'),
]);

// `assert` only narrows when the validator's type is written out (see `.assert` below)
const validator: JuniperValidator<SchemaType<typeof schema>> = makeValidator(schema);

// Type guard
if (validator.is(value)) {
    // value is typed as `number | string` here
}

// Assertion — throws if invalid
validator.assert(value);
// value is typed as `number | string` here

// Validate — returns result object
const result = validator.validate(value);
if (result.issues) {
    console.error(result.issues.map(i => i.message));
    // e.g. ['must be number', 'must be string', 'must match a schema in anyOf']
} else {
    console.log(result.value);
}
```

## Usage

`juniper-validator` is an ESM module. It must be `import`ed. To load from a CJS module, use dynamic import: `const { makeValidator } = await import('juniper-validator');`.

Pass a Juniper `Schema` instance (or a plain `JsonSchema` object) to `makeValidator`. The returned validator implements the [StandardSchema v1](https://standardschema.dev/) interface, making it compatible with any library that accepts standard validators (e.g. form libraries, OpenAPI tooling).

Ajv is used internally to compile and run validation. The `strict` option is always `true`. Keywords added with Juniper's `.metadata()` are registered as annotations, so they pass it. That needs the Juniper `Schema` instance: in a plain JSON Schema object, such as `schema.toJSON()` saved to a file, metadata can't be told apart from a misspelled keyword, so strict mode rejects it (`strict mode: unknown keyword: "x-owner"`). Register those keys with Ajv's `keywords` option: `makeValidator(json, { keywords: ['x-owner'] })`. Three of Ajv's strict checks are off by default, because they reject valid JSON Schema that Juniper builds: `strictTuples` rejects open tuples (`arraySchema().prefixItem(...)`), `allowMatchingProperties: false` rejects a property that is in `properties` and matches a `patternProperties` pattern (it must match both), and `strictRequired` rejects a `required` property that `properties` doesn't name. Pass `strictTuples: true`, `allowMatchingProperties: false` or `strictRequired: true` to turn one on. The rest stay on: they reject a part of a schema that can never apply, such as `objectSchema().anyOf([foo, nullSchema()])`, whose `null` branch the object never accepts. The error says what to change (here, make the parent `.nullable()` or drop the branch). Ajv's `discriminator` option is on by default, for Juniper's discriminated `oneOf`. Ajv's `ownProperties` option is on by default too, so properties an object only inherits, such as `constructor`, don't count as present; pass `ownProperties: false` to turn it off. A `__proto__` key that Ajv would mishandle throws: one in `properties`, `patternProperties` or `dependencies`, which Ajv skips, and one inside a property's `default` when `useDefaults` is on, which would set the inserted value's prototype ([ajv#2679](https://github.com/ajv-validator/ajv/issues/2679)). An `$async` schema throws too: Ajv validates one asynchronously, returning a Promise, but `is`, `assert` and `validate` answer as they're called.

Give strings from outside a `maxLength`. Checking a `pattern` or `format` on a string of megabytes can take long, or overflow the regular expression engine's stack, and a string over its `maxLength` never gets that far, unless `allErrors` is on, which checks every keyword regardless. The schemas themselves must be your own: Ajv compiles a schema to code, and a schema from someone else can hold a `pattern` that takes exponential time. With Ajv's `code.source` or `code.process` option, an `$id` holding `*/` throws, since it would end the comment Ajv writes it into and run as code.

`const`, `enum` and `uniqueItems` compare objects by their own properties, whatever those are named. That is a comparison of this package's own, as Ajv's throws for a value with a property named `valueOf` or `toString` ([ajv#2624](https://github.com/ajv-validator/ajv/issues/2624)), which any JSON body may hold.

Ajv stops at the first failure within a schema, so `validate` reports one issue for an object missing two properties unless you pass `allErrors: true`.

Ajv's `coerceTypes`, `useDefaults` and `removeAdditional` options change the value passed in, and `validate` returns it. They change an object or array in place, but `coerceTypes` replaces a string, number, boolean or `null` (`'10'` becomes `10`), so only `validate` can return it. `is` and `assert` can't replace the value they're given, so for a value that only matches once coerced, `is` returns `false` and `assert` throws, pointing to `validate`.

Most of the time `makeValidator` takes is Ajv compiling its metaschema, once per validator: 20 validators took about 130 ms with it and 20 ms without. To build many at startup, pass `validateSchema: false` to skip it. It is what rejects a mistake like `.multipleOf(0)`, so keep it on in a test that builds the same schemas. To skip compiling at startup altogether, generate the validators when the project is built: see [Pre-built validators](#pre-built-validators).

The validator also implements [Standard JSON Schema](https://standardschema.dev/), the same as the Juniper schema it was made from. A validator made from a plain `JsonSchema` object only supports the `'draft-2020-12'` target, and throws for the others.

## API

### `makeValidator(schema, options?)`

Creates a `JuniperValidator` from a Juniper `Schema` instance or a compiled `JsonSchema` object.

**Parameters**

| Parameter | Type                   | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schema`  | `Schema \| JsonSchema` | —       | Required. A Juniper `Schema` instance or plain JSON Schema object.                                                                                                                                                                                                                                                                                                                                                 |
| `options` | `ValidatorOptions`     | `{}`    | Optional. [Ajv constructor options](https://ajv.js.org/options.html), exported as the type `ValidatorOptions`. The `strict` option is always forced to `true`, and `jsPropertySyntax` is not supported. Standard `format`s (`email`, `uuid`, `date-time`, ...) are validated with [ajv-formats](https://www.npmjs.com/package/ajv-formats). A format passed in `formats` replaces a built-in one of the same name. |

**Returns** `JuniperValidator<T>` — a validator instance typed to the schema's inferred type.

---

### `JuniperValidator<T>`

Exported as a type. Implements the [StandardSchema v1](https://standardschema.dev/) and Standard JSON Schema v1 interfaces. Returned by `makeValidator`.

#### `.is(value): value is T`

Type guard. Returns `true` if `value` matches the schema, narrowing the type to `T`.

<!-- twoslash
import type { JuniperValidator } from 'juniper-validator';
declare const validator: JuniperValidator<string>;
declare const value: unknown;
-->
```ts
if (validator.is(value)) {
    // value is T
}
```

#### `.assert(value): asserts value is T`

Throws an `Error` if validation fails. Its message lists each issue `validate` would return, one per line at its path as a JSON Pointer (`(root)` for the value itself), such as `Value does not match schema:\n  /users/0/name: must be string`, and its `cause` holds Ajv's error objects. Narrows the type to `T` after the call.

TypeScript only narrows with an assertion function whose type is written out. Calling `assert` on `const validator = makeValidator(schema)`, or on a destructured `const { assert } = validator`, fails with `TS2775: Assertions require every name in the call target to be declared with an explicit type annotation`. Annotate the validator with `JuniperValidator<T>`, or the function with `AssertionType`:

<!-- twoslash
import { stringSchema } from 'juniper';
import { makeValidator, type AssertionType, type JuniperValidator } from 'juniper-validator';
declare const value: unknown;
declare const other: unknown;
-->
```ts
const validator: JuniperValidator<string> = makeValidator(stringSchema());
validator.assert(value);
// value is string

const assertString: AssertionType<typeof validator> = validator.assert;
assertString(other);
```

`is` and `validate` have no such restriction.

#### `.validate(value): StandardSchemaV1.Result<T>`

Convenience shorthand for the StandardSchema `~standard.validate` method. Returns `{ value: T }` on success, or `{ issues: StandardSchemaV1.Issue[] }` on failure. Each issue is an [Ajv error object](https://ajv.js.org/api.html#error-objects) with a `message` string and a `path` to the invalid value (array indices as numbers, and missing or extra properties at that property). With `coerceTypes: 'array'` or `removeAdditional`, an issue can be inside a value that another branch of the schema then replaced or removed. Its path still says where the value was.

<!-- twoslash
import type { JuniperValidator } from 'juniper-validator';
declare const validator: JuniperValidator<string>;
declare const value: unknown;
-->
```ts
const result = validator.validate(value);
if (result.issues) {
    console.error(result.issues.map(i => i.message));
}
```

---

### `standaloneModule(params)`

Generates the source of a module exporting a `JuniperValidator` for each schema, and its declarations. See [Pre-built validators](#pre-built-validators).

**Parameters**

| Parameter          | Type                                   | Default | Description                                                                                                                                                                                                                                                                                              |
| ------------------ | -------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params.schemas`   | `Record<string, Schema \| JsonSchema>` | —       | Required. The schemas, by export name. Each key must be a JavaScript identifier that isn't a reserved word or `__proto__`, and each schema an object.                                                                                                                                                    |
| `params.typesFrom` | `string`                               | —       | Optional. A module specifier, relative to the generated file (such as `'../src/schemas.js'`), of a module exporting each schema under its key. The declarations type each validator by that module's export of the same name, not by the schema passed. Without it, each is `JuniperValidator<unknown>`. |
| `params.ajv`       | `ValidatorOptions`                     | `{}`    | Optional. The same options as `makeValidator`'s. A format must be a regular expression, a string, `true` or one of `idnFormats`, and a keyword can't have a `validate` or `compile` function. `code.source`, `code.esm`, `code.formats`, `code.process`, `code.regExp` and `$comment` throw.             |

**Returns** `{ js: string; dts: string }`: the module's JavaScript, and its declarations. Write them side by side, such as `validators.js` and `validators.d.ts`.

---

### Utility Types

#### `ValidatorType<V>`

Extracts the inferred data type `T` from a `JuniperValidator<T>` instance type.

<!-- twoslash
import type { JuniperValidator } from 'juniper-validator';
declare const validator: JuniperValidator<string>;
-->
```ts
import type { ValidatorType } from 'juniper-validator';

type MyType = ValidatorType<typeof validator>;
// Equivalent to SchemaType<typeof schema>
```

#### `AssertionType<V>`

Extracts the assertion function signature from a `JuniperValidator<T>` instance type. Useful for typing parameters that accept an assertion function.

<!-- twoslash
import type { JuniperValidator } from 'juniper-validator';
declare const validator: JuniperValidator<string>;
-->
```ts
import type { AssertionType } from 'juniper-validator';

const assert: AssertionType<typeof validator> = validator.assert;
```

## IDN formats

The `idn-hostname` and `idn-email` formats, which ajv-formats lacks, need about 14 kB (gzipped) of Unicode tables. So they come from their own entry point, `juniper-validator/idn`, and only a validator that passes them loads the tables. Pass its `idnFormats` as Ajv's `formats` option:

```ts
import { stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';

const hostname = makeValidator(stringSchema().format('idn-hostname'), { formats: idnFormats });
```

Without it, `makeValidator` rejects a schema using either format, as Ajv's strict mode rejects any unknown format, and the error says to pass `idnFormats`. To add formats of your own too, spread it: `{ formats: { ...idnFormats, sku: /^[A-Z]{3}-\d{4}$/v } }`.

A hostname is checked by IDNA2008 and an email address by RFC 6531, with Unicode 18.0 tables built into the package, so which characters a label may hold doesn't depend on the runtime. Only normalizing a hostname to NFC uses the runtime's own Unicode data (Unicode 16 on Node 22), so a hostname with characters newer than that may normalize, and so validate, differently from one runtime to the next.

## Pre-built validators

`makeValidator` compiles a schema each time it's called: Ajv writes JavaScript for the schema and evaluates it with `new Function`. That costs tens of milliseconds in every process, which adds up when every process starts cold (a Lambda function, say), and some runtimes don't allow `new Function` at all (Cloudflare Workers, or a page with a strict Content Security Policy).

Ideally that work happens once, when the project is built, and each process only loads the result. `standaloneModule` does this with Ajv's [standalone code](https://ajv.js.org/standalone.html). It takes the schemas by name, and returns the source of a module and its declarations, which export a ready `JuniperValidator` for each. Each is compiled on its own, as `makeValidator` compiles each schema, so it validates the same way as `makeValidator`'s with the same options, with the same issues and `assert` messages, and is typed by its schema.

A script run by the build generates the module:

<!-- twoslash
// @filename: schemas.d.ts
declare module '@my-app/schemas' {
    import type { Schema } from 'juniper';
    export const note: Schema<{ text: string }>;
    export const user: Schema<{ name: string }>;
}
// @filename: index.ts
/// <reference types="node" />
-->
```ts
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { standaloneModule } from 'juniper-validator';
import * as schemas from '@my-app/schemas';

const { js, dts } = standaloneModule({
    schemas: { note: schemas.note, user: schemas.user },
    // Imported by the declarations, relative to the generated file
    typesFrom: '@my-app/schemas',
});

await rm('generated', { force: true, recursive: true });
await mkdir('generated');
await writeFile('generated/validators.js', js);
await writeFile('generated/validators.d.ts', dts);
```

And the code imports it:

<!-- twoslash
// @filename: validators.d.ts
declare module '*/generated/validators.js' {
    import type { JuniperValidator } from 'juniper-validator';
    export const note: JuniperValidator<{ text: string }>;
}
// @filename: index.ts
declare const body: unknown;
-->
```ts
import { note } from '../generated/validators.js';

note.assert(body);
// body is typed by the `note` schema here
```

Generate the module in a build step that runs before the code that imports it is compiled, into a folder git ignores. Don't commit it or edit it by hand. It's only right for the schemas, options and versions of `juniper-validator` and Ajv it was generated from, and a build step generates it again whenever one of them changes. The schemas need to be importable before the rest of the code is built, so keep them in a package or module of their own. The [`juniper-validator-standalone` e2e package](https://github.com/JacobLey/leyman/tree/main/e2e/juniper-validator-standalone) generates validators this way, as an Nx target with the right inputs and outputs.

- The generated module imports only `juniper-validator/standalone`, and `juniper-validator/idn` when `idnFormats` is passed. It never loads Ajv's compiler or Juniper, and works under pnpm's strict layout, where your project can't import `ajv` itself.
- Each key becomes a named export, so it must be a JavaScript identifier that isn't a reserved word or `__proto__`. The name of a global, such as `Object`, is fine.
- With `typesFrom`, the declarations take each validator's type from that module's export of the same name, not from the schema passed, so it must export exactly those schemas. If it can't be found, or lacks a key, the validator is typed `JuniperValidator<never>`, so code using it fails to compile, even under `skipLibCheck`.
- Schemas in one module don't see each other: a `$ref` from one key's schema to another's fails, as it does with `makeValidator`, and two keys may share an `$id`.
- The keys are sorted, so the same schemas, options and versions always give the same output, whatever order they are passed in.
- A format must be a regular expression (a string is made one), `true`, or one of the built-in ones (those of ajv-formats, `iri`, `iri-reference` and `idnFormats`), because a function can't be written into the module. A format that is a function or an object throws, naming it. So does a keyword with a `validate` or `compile` function (one defined by `code` or `macro` works), the `code.source`, `code.esm`, `code.formats`, `code.process`, `code.regExp` and `$comment` options, `$async` schemas, a schema that isn't an object, an `$id` holding `*/`, which would end the comment Ajv writes it into, and a `__proto__` key anywhere in a schema (Ajv's `schemas` option included), which an object literal in the module would take for the prototype ([ajv#2679](https://github.com/ajv-validator/ajv/issues/2679)).
- `~standard.jsonSchema` returns the schema's draft 2020-12 JSON Schema, which the module holds, and throws for any other target, the same as a validator made from a plain JSON Schema object.

On the four schemas of the [OpenAPI demo](https://jacobley.github.io/leyman/demos/openapi/), a fresh Node.js 26 process that loads the validators and validates a value with each took 92 ms with `makeValidator`, 57 ms with `validateSchema: false`, and 17 ms with the generated module, where a process that does nothing took 12 ms. The `makeValidator` runs include importing the schemas, which loads Juniper, as a real app's would (about 10 ms of it). Validating took the same time either way. The [docs site](https://jacobley.github.io/leyman/packages/juniper-validator/guides/pre-built-validators) has the full results and the command to reproduce them.

`juniper-validator/standalone` is what generated code runs on: `fromStandalone`, which wraps one of Ajv's standalone functions as a `JuniperValidator`, Ajv's runtime helpers, and the formats of ajv-formats. Only generated code should need to import it, but its exports are covered by semver like the rest of the package, since generated modules depend on their names.

## Also See

- [`juniper`](https://www.npmjs.com/package/juniper) — JSON Schema builder with static TypeScript inference; used to create the schemas passed to `makeValidator`
- [StandardSchema](https://standardschema.dev/) — the interface `JuniperValidator` implements
- [Ajv](https://ajv.js.org/) — the underlying JSON Schema validator
