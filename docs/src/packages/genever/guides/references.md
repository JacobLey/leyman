---
description: Generate one file of types from a schema that references other files and URLs.
---

# References to other files

A `$ref` may point at another file, or a URL, relative to the schema it is in: `{ "$ref": "./address.json" }`, `{ "$ref": "https://example.com/schemas/user.json#/$defs/Name" }`. The CLI and `geneverFile` load each one, and everything it references in turn, and the output is still one file:

- In an OpenAPI document, any schema may: a component, or a schema in an operation's parameters, request body or responses.
- An OpenAPI document may be split across files. A reference object (a path item, parameter, request body, response or header that is only a `$ref`) may point at another file, such as `./paths/pets.yaml` or `./responses.yaml#/NotFound`, and a schema may point into another OpenAPI document, such as `./common.yaml#/components/schemas/Error`. Of another document, only the schemas used become types, named as in the input (`Error`). Its schemas keep its own OpenAPI version, and a file of OpenAPI objects without one has the version of the document that refers to it.
- Each referenced file becomes a type named after its `title`, or else its file name (`address.json` is `Address`). Two of the same name are numbered (`Address2`).
- A file referenced twice is one type, also by two URLs, such as one that redirects to the other. But two files can't identify as the same URI ([JSON Schema 2020-12 §9.1.2](https://json-schema.org/draft/2020-12/json-schema-core#section-9.1.2)): a file whose `$id` is the URL of another file loaded, or of the input, throws a `GeneverLoadError`.
- A file that only holds `$defs` (shared definitions) is not a type itself, but its definitions are, when referenced.
- Files without a `$schema` are read in the input's dialect: JSON Schema 2020-12, or the OpenAPI version of an OpenAPI document.
- A file or URL that can't be loaded throws a `GeneverLoadError`.
- A `.yaml` or `.yml` file, or a URL served as YAML, is read as YAML. See [YAML](/packages/genever/reference/api#yaml).

Loaded files are embedded with an absolute `$id`, following the bundling process of JSON Schema 2020-12, so `$ref`s resolve to them unchanged, and `$id` and `$anchor` inside them work as in the original files. A relative `$ref` in a URL resolves against where it redirected to, if it did. Each URL has 30 seconds to load, its redirects and body included, or it fails with a `GeneverLoadError`. A URL can't refer to files: a `file:` `$ref` or `$id` in one fails, so whoever serves it can't have your files written into the types. `--no-fetch` (or `fetch: false`) loads files only, never URLs: a `$ref` to a URL fails with a `GeneverLoadError`, unless a loaded schema declares that URL as its `$id`, such as a copy committed next to the input. `--fetch-host example.com` (or `fetch: ['example.com']`) loads only URLs of the hosts listed, and only follows redirects to them. A host matches on any port unless it names one (`localhost:8080`), and `*.example.com` matches subdomains of `example.com`, but not `example.com` itself. `genever()` itself reads one document, and doesn't load anything: bundle first, or use `geneverFile`.

## Example

```json
// user.json
{
  "type": "object",
  "properties": {
    "home": { "$ref": "./address.json" },
    "work": { "$ref": "./address.json" }
  },
  "required": ["home"]
}
```

```json
// address.json
{ "title": "Address", "type": "object", "properties": { "city": { "type": "string" } } }
```

`npx genever user.json --name User --write` writes one `user.ts`:

```ts
export type User = {
    home: Address;
    work?: Address;
};

export type Address = {
    city?: string;
};
```

Run genever with `--write` again whenever a referenced file changes. Without it, genever checks the generated file against every file it references, as of the run.

## A split OpenAPI document

```yaml
# api.yaml
openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths:
  /pets: { $ref: './paths/pets.yaml' }
```

```yaml
# paths/pets.yaml
get:
  operationId: listPets
  responses:
    '200':
      description: The pets
      content:
        application/json:
          schema: { type: array, items: { $ref: '../common.yaml#/components/schemas/Pet' } }
    '404': { $ref: '../common.yaml#/components/responses/NotFound' }
```

`common.yaml` is an OpenAPI document of its own, with `components.schemas.Pet` and `components.responses.NotFound`. `npx genever api.yaml --write` writes the same types as for one file with all three in it: `Paths`, `Operations` and `Pet`, and any schema `NotFound` uses. Components of `common.yaml` that aren't used are left out, and so are its `paths`.

## Checking without fetching

A check regenerates the file, so it fetches every URL again, and fails when a remote schema changed even though nothing in the repository did. With `--manifest generated.json` (or `manifest`), genever also records the output in a [populate-files manifest](/packages/populate-files/guides/manifest), with the input's path, hashes of everything it read, its own version, and the options. A check with the same manifest then passes without loading anything if all of these hold: the input's path, the version and the options match, the output is unedited, and every _file_ it read is unchanged. URLs are trusted as recorded. Otherwise it regenerates as usual, and fails with what is out of date. Run genever with `--write` to pick up remote changes, which then show up as a diff in review.

The manifest also records a hash of the output, so, as with `--signed`, an output edited by hand is not overwritten: genever fails rather than lose the edit. `--force` overwrites it anyway.

```sh
npx genever schema.json --manifest generated.json --write    # writes schema.ts and generated.json
npx genever schema.json --manifest generated.json            # in CI: no network needed
```
