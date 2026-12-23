---
description: Generate validators when the project is built, so a process loads them instead of compiling schemas with Ajv.
---

# Pre-built validators

`makeValidator` compiles a schema each time it's called. Ajv writes JavaScript for the schema, then evaluates it with `new Function`, and compiles its metaschema to check the schema first. That takes tens of milliseconds in every process that builds a validator, which adds up when processes start cold (a Lambda function, or a CLI). Some runtimes don't allow `new Function` at all (Cloudflare Workers, or a page with a strict Content Security Policy).

Ideally the compiling happens once, when the project is built, and each process only loads the result. `standaloneModule` generates that result with Ajv's [standalone code](https://ajv.js.org/standalone.html): the source of a module exporting a ready validator for each schema, and its declarations, typed by the schemas.

## Generating the module

`standaloneModule` takes the schemas by name, and returns the module's JavaScript (`js`) and declarations (`dts`), for a script run by the build to write side by side:

```ts
// @noErrors
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { isSchema } from 'juniper';
import { standaloneModule } from 'juniper-validator';
import * as spec from '@my-app/spec';

// Every schema the module exports, under its export name
const schemas = Object.fromEntries(Object.entries(spec).filter(([, value]) => isSchema(value)));

const { js, dts } = standaloneModule({ schemas, typesFrom: '@my-app/spec' });

await rm('generated', { force: true, recursive: true });
await mkdir('generated');
await writeFile('generated/validators.js', js);
await writeFile('generated/validators.d.ts', dts);
```

Each key becomes a named export of the module, so it must be a JavaScript identifier that isn't a reserved word (or `__proto__`). The name of a global is fine, `Object` included.

`typesFrom` is the module the declarations import each schema's type from, as a specifier relative to the generated file (`'../src/schemas.js'`, or a package name). The declarations type each validator by that module's export of the same name, not by the schema passed to `standaloneModule`, so `typesFrom` must export exactly those schemas, each under its key. If it can't be found, or lacks a key, that validator is typed `JuniperValidator<never>`, so code using it fails to compile, even under `skipLibCheck`. Without `typesFrom`, each validator is a `JuniperValidator<unknown>`.

The code then imports the validators from the generated file:

```ts
// @noErrors
import { noteSchema } from '../generated/validators.js';

export const createNote = (body: unknown) => {
    noteSchema.assert(body);
    // body is typed by `noteSchema` from here on
};
```

Each export is declared with its type written out, so `assert` narrows without the annotation `makeValidator`'s validators need.

Each validator is compiled on its own, as `makeValidator` compiles each schema, so it validates the same way as `makeValidator`'s validator for that schema and options. It returns the same issues (`verbose` ones included) and throws the same `assert` messages. Schemas in one module don't see each other: a `$ref` from one key's schema to another's fails, as it does with `makeValidator`, and two keys may share an `$id`. `~standard.jsonSchema` returns the schema's draft 2020-12 JSON Schema, which the module holds. Other targets throw, as for a validator made from a plain JSON Schema object.

## Generate it in the build

Generate the module as a build step that runs before the code importing it is compiled, into a folder git ignores. Don't commit it, and don't edit it. It's only right for the exact schemas, options and versions of `juniper-validator` and Ajv it was generated from, and a build step generates it again whenever one of those changes, where a committed copy goes stale without anyone noticing.

The script imports the schemas before the rest of the code is built, so keep them in a package or a module of their own, which imports nothing that needs building first. The OpenAPI demo's spec package is one: its schemas are what the [`juniper-validator-standalone`](https://github.com/JacobLey/leyman/tree/main/e2e/juniper-validator-standalone) e2e package generates validators from, as an Nx target. Its inputs are the script, the package's dependencies and their builds, and its output is the folder it writes, so Nx runs it again exactly when the output would change, and restores the folder from its cache otherwise.

The output is deterministic. The keys are sorted, and each schema's code is generated on its own, so the same schemas, options and versions always give the same bytes, whatever order the schemas are passed in.

## What the module imports

The generated module imports only `juniper-validator/standalone`, and `juniper-validator/idn` when `idnFormats` is passed. It never loads Ajv's compiler or Juniper, and it never imports `ajv` itself, so it works under pnpm's strict layout, where a project can't import a package it doesn't depend on.

`juniper-validator/standalone` is what generated code runs on: `fromStandalone`, which wraps one of Ajv's standalone functions and its JSON Schema as a `JuniperValidator`, the helpers that code calls (deep equality and string length), and the formats of ajv-formats. Only generated code should need to import it. Its exports are still covered by semver, because generated modules depend on their names.

## Options and formats

`ajv` takes the same options as `makeValidator`, with the same defaults. What generated code can't hold throws when the module is generated:

- A format that is a function, or an object (`{ validate: ... }`). A regular expression is written into the module, and so are a string (made a regular expression), `true` (which ignores the format) and the built-in formats (those of ajv-formats, `iri` and `iri-reference`). `idnFormats` from `juniper-validator/idn` is the one set of functions allowed, since generated code imports it from there. Any other format throws, naming it.
- A keyword in `keywords` defined with a `validate` or `compile` function, which runs as a value is validated. A keyword defined by `code` or `macro`, which run as the module is generated, works, and so does one with neither (an annotation).
- The `code.source`, `code.esm` and `code.formats` options, which `standaloneModule` sets itself, `code.regExp`, a regular expression engine, and `code.process`, which Ajv only applies to the code it runs itself.
- The `$comment` option, as Ajv's code for it calls the Ajv instance.
- `$async` schemas, as a `JuniperValidator` validates synchronously.
- A schema that isn't an object (a boolean schema), and an `$id` holding `*/`, which would end the comment Ajv writes the `$id` into, and let the rest run as code.
- A `__proto__` key anywhere in a schema (the schemas of Ajv's `schemas` option included, as are their `$id`s above), such as `{ "const": { "__proto__": 1 } }`. Ajv writes values like a `const` into the module as object literals, where `__proto__` sets the object's prototype instead of a property, so the validator would accept `{}` and reject the value the schema names ([ajv#2679](https://github.com/ajv-validator/ajv/issues/2679)). Ajv ignores `__proto__` in `properties` anyway.

```ts
import { stringSchema } from 'juniper';
import { standaloneModule } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';

const { js, dts } = standaloneModule({
    schemas: {
        sku: stringSchema().format('sku'),
        host: stringSchema().format('idn-hostname'),
    },
    ajv: { formats: { ...idnFormats, sku: /^[A-Z]{3}-\d{4}$/v }, allErrors: true },
});
```

## Startup time

On the four schemas of the [OpenAPI demo](/demos/openapi/), a fresh Node.js process loads the validators and validates a value with each. Each variant ran 30 times, one process at a time, with Node.js 26 on Linux (arm64).

The `makeValidator` variants also import the demo's spec package, as a real app using `makeValidator` would, which loads Juniper and builds the schemas: that alone adds about 10 ms to a process that does nothing. The generated module skips that too, as well as compiling.

| Variant                                      | Median | 90th percentile | Files loaded |
| -------------------------------------------- | ------ | --------------- | ------------ |
| A process that does nothing                  | 12 ms  | 14 ms           |              |
| `makeValidator`                              | 92 ms  | 98 ms           | 127 (433 kB) |
| `makeValidator` with `validateSchema: false` | 57 ms  | 63 ms           | 127 (433 kB) |
| The generated module                         | 17 ms  | 19 ms           | 8 (40 kB)    |

The generated module is 21 kB (2.5 kB gzipped). Once loaded, validating a note took the same time either way, about 0.5 µs for a valid note and 0.3 µs for an invalid one. That is a single sample (one run of 200,000 calls each), so take it as rough.

To run it yourself, in a checkout of [the repository](https://github.com/JacobLey/leyman), with its devcontainer:

```sh
nx run @leyman/e2e-juniper-validator-standalone:bench
```

It prints the results as JSON. The times depend on the machine.
