# e2e-juniper-validator-standalone

Generates validators from the OpenAPI demo's schemas at build time with juniper-validator's standaloneModule, and checks they are typed and validate like makeValidator's.

[`juniper-validator`](../../apps/juniper-validator)'s `makeValidator` compiles each schema with Ajv when a process starts. Its `standaloneModule` does that work at build time instead, and writes a module of ready validators that a process only has to load. This package is the way we recommend setting that up: the `generate-validators` target runs [`test/generate-validators.ts`](./test/generate-validators.ts), which passes every Juniper schema [`@leyman/demo-openapi-spec`](../../demos/openapi/spec) exports to `standaloneModule`, and writes the result to `generated/validators.js` and `generated/validators.d.ts`.

`generated/` is ignored by git, never committed or edited by hand. The target is part of `build`, and Nx hashes what the output depends on: the script, `package.json`, and the builds of the packages it imports (the spec, `juniper-validator` and Juniper). So it runs again exactly when the output would change, and is restored from the cache otherwise. The test targets hash the generated files, so they run again when those change.

The integration tests import the generated module under pnpm's real layout, where `juniper-validator` is the only validator this package depends on (it can't import `ajv`), and check that:

- each validator is typed by its schema, and `assert` narrows
- each validates, reports issues and asserts the same way as `makeValidator` on the same schema
- the module imports nothing but `juniper-validator/standalone`

## Bench

```sh
nx run @leyman/e2e-juniper-validator-standalone:bench
```

[`test/bench.ts`](./test/bench.ts) prints JSON: the time a fresh Node.js process takes to load the four validators and validate a value with each, built with `makeValidator`, with `makeValidator` and `validateSchema: false`, and from the generated module, against a process that does nothing (30 runs each, median and 90th percentile); the time per validation once loaded; and the size of the generated module and of the files each variant loads. It never runs in CI, since timings depend on the machine. The results are on the [docs site](https://jacobley.github.io/leyman/packages/juniper-validator/guides/pre-built-validators#startup-time).

It is not published, and has no source of its own: only tests and the scripts its targets run.
