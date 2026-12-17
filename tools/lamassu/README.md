# lamassu

A [lamassu](https://en.wikipedia.org/wiki/Lamassu) is the winged, human-headed bull of Assyrian palaces, carved into the gateways to guard who passes. This lamassu guards rows: an authorization gate every row goes through before an application sees it.

A policy names resources, their columns, the views (sets of columns) a caller can ask for, and each view's allow and deny rules, in a small closed language that is plain data. A gate, created per request for one principal, checks rows against it, loading the facts the rules read in batches and in a fixed order, and explains each decision.

Every implementation follows one [specification](./ts/SPEC.md) and passes the same [test vectors](./test-vectors/), so a policy decides the same way, and calls its loaders in the same order, in any language.

| Directory                         | What it is                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------- |
| [`ts`](./ts/)                     | The TypeScript implementation, published as [`lamassu`](https://www.npmjs.com/package/lamassu) |
| [`go`](./go/)                     | The Go implementation, with a rule builder, typed calls over Go structs and a test kit (not released yet) |
| [`test-vectors`](./test-vectors/) | The cases every implementation passes (not published)                            |
| [`ts/SPEC.md`](./ts/SPEC.md)      | The specification, version 0.1                                                   |
