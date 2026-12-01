<div style="text-align:center">

# Juniper Validator

StandardSchema-compliant validator for [Juniper](https://www.npmjs.com/package/juniper) schemas.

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
  - [Utility Types](#utility-types)
- [IDN formats](#idn-formats)
- [Also See](#also-see)

## Install

```sh
npm i juniper juniper-validator
```

`juniper` is a required peer dependency (`^2.4.0`). Requires Node.js 22.13 or later. `ajv`, `ajv-formats` and `punycode-esm` are installed with this package. Only [`juniper-validator/idn`](#idn-formats) uses `punycode-esm`.

## Example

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

Ajv is used internally to compile and run validation. The `strict` option is always `true`. Keywords added with Juniper's `.metadata()` are registered as annotations, so they pass it. That needs the Juniper `Schema` instance: in a plain JSON Schema object, such as `schema.toJSON()` saved to a file, metadata can't be told apart from a misspelled keyword, so strict mode rejects it (`strict mode: unknown keyword: "x-owner"`). Register those keys with Ajv's `keywords` option: `makeValidator(json, { keywords: ['x-owner'] })`. Three of Ajv's strict checks are off by default, because they reject valid JSON Schema that Juniper builds: `strictTuples` rejects open tuples (`arraySchema().prefixItem(...)`), `allowMatchingProperties: false` rejects a property that is in `properties` and matches a `patternProperties` pattern (it must match both), and `strictRequired` rejects a `required` property that `properties` doesn't name. Pass `strictTuples: true`, `allowMatchingProperties: false` or `strictRequired: true` to turn one on. The rest stay on: they reject a part of a schema that can never apply, such as `objectSchema().anyOf([foo, nullSchema()])`, whose `null` branch the object never accepts. The error says what to change (here, make the parent `.nullable()` or drop the branch). Ajv's `discriminator` option is on by default, for Juniper's discriminated `oneOf`. Ajv's `ownProperties` option is on by default too, so properties an object only inherits, such as `constructor`, don't count as present; pass `ownProperties: false` to turn it off.

Ajv stops at the first failure within a schema, so `validate` reports one issue for an object missing two properties unless you pass `allErrors: true`.

Most of the time `makeValidator` takes is Ajv compiling its metaschema, once per validator: 20 validators took about 130 ms with it and 20 ms without. To build many at startup, pass `validateSchema: false` to skip it. It is what rejects a mistake like `.multipleOf(0)`, so keep it on in a test that builds the same schemas.

The validator also implements [Standard JSON Schema](https://standardschema.dev/), the same as the Juniper schema it was made from. A validator made from a plain `JsonSchema` object only supports the `'draft-2020-12'` target, and throws for the others.

## API

### `makeValidator(schema, options?)`

Creates a `JuniperValidator` from a Juniper `Schema` instance or a compiled `JsonSchema` object.

**Parameters**

| Parameter | Type                   | Default | Description                                                                                                                                                                                                                                                                                        |
| --------- | ---------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`  | `Schema \| JsonSchema` | —       | Required. A Juniper `Schema` instance or plain JSON Schema object.                                                                                                                                                                                                                                 |
| `options` | `AjvOptions`           | `{}`    | Optional. [Ajv constructor options](https://ajv.js.org/options.html). The `strict` option is always forced to `true`, and `jsPropertySyntax` is not supported. Standard `format`s (`email`, `uuid`, `date-time`, ...) are validated with [ajv-formats](https://www.npmjs.com/package/ajv-formats). |

**Returns** `JuniperValidator<T>` — a validator instance typed to the schema's inferred type.

---

### `JuniperValidator<T>`

Exported as a type. Implements the [StandardSchema v1](https://standardschema.dev/) and Standard JSON Schema v1 interfaces. Returned by `makeValidator`.

#### `.is(value): value is T`

Type guard. Returns `true` if `value` matches the schema, narrowing the type to `T`.

```ts
if (validator.is(value)) {
    // value is T
}
```

#### `.assert(value): asserts value is T`

Throws an `Error` if validation fails. Its message lists each issue `validate` would return, one per line at its path as a JSON Pointer (`(root)` for the value itself), such as `Value does not match schema:\n  /users/0/name: must be string`, and its `cause` holds Ajv's error objects. Narrows the type to `T` after the call.

TypeScript only narrows with an assertion function whose type is written out. Calling `assert` on `const validator = makeValidator(schema)`, or on a destructured `const { assert } = validator`, fails with `TS2775: Assertions require every name in the call target to be declared with an explicit type annotation`. Annotate the validator with `JuniperValidator<T>`, or the function with `AssertionType`:

```ts
const validator: JuniperValidator<string> = makeValidator(stringSchema());
validator.assert(value);
// value is string

const assertString: AssertionType<typeof validator> = validator.assert;
assertString(other);
```

`is` and `validate` have no such restriction.

#### `.validate(value): StandardSchemaV1.Result<T>`

Convenience shorthand for the StandardSchema `~standard.validate` method. Returns `{ value: T }` on success, or `{ issues: StandardSchemaV1.Issue[] }` on failure. Each issue is an [Ajv error object](https://ajv.js.org/api.html#error-objects) with a `message` string and a `path` to the invalid value (array indices as numbers, and missing or extra properties at that property).

```ts
const result = validator.validate(value);
if ('issues' in result) {
    console.error(result.issues.map(i => i.message));
}
```

---

### Utility Types

#### `ValidatorType<V>`

Extracts the inferred data type `T` from a `JuniperValidator<T>` instance type.

```ts
import type { ValidatorType } from 'juniper-validator';

type MyType = ValidatorType<typeof validator>;
// Equivalent to SchemaType<typeof schema>
```

#### `AssertionType<V>`

Extracts the assertion function signature from a `JuniperValidator<T>` instance type. Useful for typing parameters that accept an assertion function.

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

## Also See

- [`juniper`](https://www.npmjs.com/package/juniper) — JSON Schema builder with static TypeScript inference; used to create the schemas passed to `makeValidator`
- [StandardSchema](https://standardschema.dev/) — the interface `JuniperValidator` implements
- [Ajv](https://ajv.js.org/) — the underlying JSON Schema validator
