# e2e-juniper-comparison

Builds the same schemas with [`juniper`](../../apps/juniper) and the top JSON Schema builders for TypeScript, and checks what each emits and infers, for the report on the docs site.

The libraries are [TypeBox](https://github.com/sinclairzx81/typebox), [Zod](https://zod.dev) (with `z.toJSONSchema`), Zod Mini (the same package's functional API, `zod/mini`) and [Valibot](https://valibot.dev) (with `@valibot/to-json-schema`). fluent-json-schema isn't among them: it emits draft-07 only, and infers no type.

Each library builds the schemas in [`src/schemas.ts`](./src/schemas.ts) in its own module under [`src/libraries/`](./src/libraries/), the way its documentation writes them: an object with optional, nullable, formatted and patterned fields, a tuple, a discriminated union, and a recursive tree. A string that must start with `usr_` uses each library's most precise documented way to type it: a template literal in TypeBox and Zod, `startsWith()` in Juniper, which types the prefix, and `startsWith()` in Valibot, which leaves it `string`. Valibot has no schema for a template literal type: `custom()` can type the prefix but can't be converted to JSON Schema, and a `transform()` that casts the output to `` `usr_${string}` `` types it too, converting to `pattern: "^usr_"` with `typeMode: 'input'`. The report leaves that out, since the type comes from a cast rather than from the check. Each module imports only its library, so it is also what the bundle row measures.

The rows:

- **JSON Schema 2020-12:** each schema is emitted, then compiled by Ajv 2020-12 outside strict mode (which checks the 2020-12 meta-schema and resolves references), and again with `strict: true` and ajv-formats.
- **Samples:** each schema has values that are valid or invalid by design. They are checked against the emitted JSON Schema, against the inferred type (with the TypeScript compiler), and against the OpenAPI 3.0 output. None breaks a rule a type can't express, such as a length or a format. A schema that fails to compile leaves its samples not checked, and a cell counts them apart from the samples checked.
- **OpenAPI 3.0:** every schema goes in one document's `components.schemas`, which `@apidevtools/swagger-parser` validates. Each library emits them together, in the way its documentation gives for schemas that reference each other: Juniper's `components()`, Valibot's `toJsonSchemaDefs()` with `overrideRef`, and Zod's `z.toJSONSchema()` given a registry, with `uri` pointing each reference into `components.schemas`. Each sample is then checked against its schema's place in the document, so a `$ref` resolves as OpenAPI resolves it.
- **Mistakes:** code with a mistake in it (a keyword for another type, a misspelled keyword, a validation keyword passed as an annotation, a `required` key not in `properties`), type-checked beside the same code without the mistake. A library with no way to make a mistake says so.
- **Bundle size:** each library's module bundled by esbuild for the browser, minified and gzipped. It is documentation, with no bounds.

A nightly workflow runs `nx run @leyman/e2e-juniper-comparison:comparison-report`, which writes `report/juniper.json`. It never gates anything: it isn't part of `verify`, and doesn't run on pull requests or pushes.

Tests only assert juniper's own results. Another library's results are what the report shows: one failing a check, or throwing, is a result, and doesn't fail anything.

Add a library with a module in [`src/libraries/`](./src/libraries/) and an entry in [`src/libraries.ts`](./src/libraries.ts), and a row in [`src/report.ts`](./src/report.ts).

What the report doesn't cover (validation, transforms, ecosystem) is written by hand in [juniper's WHY file](../../apps/juniper/WHY-JUNIPER.md#comparisons), with the versions inspected. Re-check it now and then, and bump the versions.

It is not published.
