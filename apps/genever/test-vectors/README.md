# genever-test-vectors

Schemas and sample values shared by every genever implementation: Juniper fixtures, schemas Juniper can't build with values a validator accepts, and schemas genever rejects, as TypeScript, and as JSON for the Go implementation.

The [TypeScript genever](../ts/) checks that each fixture's generated type is the type Juniper infers, accepts every sample, and refuses every rejected value. The [Go implementation](../go/) can't run Juniper, so it reads the same fixtures as JSON, and checks that every sample decodes into its generated types and encodes back unchanged, and that every rejected value fails to decode. Both are held to the same schemas, not to each other. Both also reject the same error cases with the same kind of error, at the same JSON Pointer.

```ts
import { invalidSchemas, juniperSchemas, openApiSchemas, sampleSchemas, strictSchemas, unsupportedSchemas } from '@leyman/genever-test-vectors';
```

Implementations in other languages read the JSON files under [`out/`](./out/) by path, from the working copy, so the published Go module needs no module of vectors.

## Format

The `populate-files` target writes `out/fixtures/<name>.json` for each export of [`src/juniper-schemas.ts`](./src/juniper-schemas.ts), committed, and CI fails if one is stale:

```json
{
    "schema": { "type": "array", "prefixItems": [{ "type": "string" }, { "type": "number" }], "items": false },
    "samples": [["", -5.4e-323], ["a", 12]]
}
```

`schema` is the fixture's `toJSON()`, and `samples` are values it accepts, from [juniper-arbitrary](../../juniper-arbitrary/) with a fixed seed, so the files only change when the fixtures (or juniper-arbitrary) do. A fixture that accepts nothing (`never`) has none.

It writes `out/samples/<name>.json`, in the same form, for each case of [`src/sample-schemas.ts`](./src/sample-schemas.ts): a schema Juniper can't build, with values written by hand, which every implementation's types must hold too. Ajv must accept each, or the target fails. A case may also list `rejected` values, which Ajv must reject, or the target fails, and every implementation's types must refuse:

```json
{
    "schema": { "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": { "not": {} } },
    "samples": [{}, { "a": "a" }],
    "rejected": [
        { "value": { "b": 1 } },
        { "value": {}, "acceptedBy": { "go": "A struct has no way to require one property of several" } }
    ]
}
```

The TypeScript genever refuses a value when a literal of it doesn't type-check (each is checked under `// @ts-expect-error`), and the Go implementation when it fails to decode into the generated type. Where an implementation's types can't refuse a value, `acceptedBy` says why, keyed by its language (`ts` or `go`): its runner then checks the value is still accepted, so the mark goes once the types refuse it, rather than the value being skipped without a word.

It writes `out/openapi/<version>.json` for OpenAPI 3.0.3 and 3.1.0: a `document` with the fixtures of [`src/openapi-schemas.ts`](./src/openapi-schemas.ts) as its `components.schemas`, and `samples` of each component, by name.

It also writes `out/errors.json` from [`src/error-schemas.ts`](./src/error-schemas.ts): each kind of error (`invalid`, `strict` or `unsupported`) maps a case's name to the schema, any options, and the pointer to the fault:

```json
{
    "invalid": {
        "type is unknown": { "schema": { "type": "date" }, "pointer": "#/type" }
    },
    "strict": {
        "unknown keyword": { "schema": { "type": "string", "foo": 1 }, "pointer": "#/foo" }
    },
    "unsupported": {
        "$dynamicRef": { "options": { "strict": false }, "schema": { "$dynamicRef": "#node" }, "pointer": "#/$dynamicRef" }
    }
}
```

`options` takes `openApi30` and `strict`, as genever's options do. Each `strict` case is accepted with strict mode off.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/genever-test-vectors:build   # regenerates out/
```
