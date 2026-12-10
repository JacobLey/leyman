---
description: Juniper, TypeBox, Zod and Valibot build the same schemas every night, checked for what they emit, what they infer, and which mistakes fail to compile
---

# Comparison

Every night, a [workflow](https://github.com/JacobLey/leyman/blob/main/.github/workflows/comparison-report.yml) builds the same schemas with Juniper and the top JSON Schema builders for TypeScript, and this page shows the latest report:

- [TypeBox](https://github.com/sinclairzx81/typebox), whose types are JSON Schema.
- [Zod](https://zod.dev), with its `z.toJSONSchema()`, and Zod Mini, the same package's functional API (`zod/mini`), which bundles smaller.
- [Valibot](https://valibot.dev), with `@valibot/to-json-schema`.

Each library builds the schemas [its own way](https://github.com/JacobLey/leyman/tree/main/e2e/juniper-comparison/src/libraries), as its documentation writes them: a user object with optional, nullable, formatted and patterned fields, a tuple, a discriminated union, and a recursive tree. A string that must start with `usr_` uses each library's most precise documented way to type it: a template literal in TypeBox and Zod, `startsWith()` in Juniper, which types the prefix, and `startsWith()` in Valibot, which leaves it `string`. Valibot's only typed alternative, `custom()`, can't be converted to JSON Schema. Each schema has samples that are valid or invalid by design, and the report checks them against the emitted JSON Schema, the inferred type and the OpenAPI 3.0 output. It also type-checks four common mistakes in each library's API, and bundles what each library needs to build and emit the schemas. Only Juniper's results are tested: the rest are what each library did in this run, at the version shown.

## What the report doesn't show

Juniper only builds schemas, and does less than the others in some ways:

- It doesn't validate data, so an app needs a validator beside it, such as [Ajv](https://ajv.js.org/) or [juniper-validator](/packages/juniper-validator/). TypeBox, Zod and Valibot validate, and Zod and Valibot are validation libraries first.
- A recursive schema's type is declared by hand (`defineRecursive<Tree>`), as in Valibot. TypeBox and Zod infer it.
- It has far fewer users than the others, so fewer tools, guides and answers are written for it. Every schema implements [Standard JSON Schema](https://standardschema.dev/), and Zod and TypeBox schemas can be [imported](/packages/juniper/guides/importing-schemas), which helps.
- It isn't the smallest bundle: see the last row.

The schemas are ones every library can emit. Zod and Valibot schemas can also hold refinements and transforms, which JSON Schema can't express: Zod drops a refinement from its export and throws on a transform or `z.date()`, and Valibot throws on each. Juniper has neither, so its schema and its JSON Schema are the same thing. [Why Juniper](/packages/juniper/why#comparisons) covers the libraries and tools the report leaves out.

To run the comparison yourself, from a checkout of the repository:

```sh
nx run @leyman/e2e-juniper-comparison:comparison-report
```

It writes `e2e/juniper-comparison/report/juniper.json`. Every run gives the same results for the same versions. The comparison can't run in the browser, since it needs the TypeScript compiler, esbuild and the file system.

<JuniperComparison />
