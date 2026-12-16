# lamassu-go

Go implementation of [lamassu](../), written from the [specification](../ts/SPEC.md) rather than translated from the TypeScript source, and tested against the shared [test vectors](../test-vectors/). It is in progress, and not published yet.

## Scopes

`Gate.Scope` returns a `Scope`, SPEC.md's filter for the rows a request may see, with its fields exported so an app can write its own translator. `PostgresTranslator` turns one into SQL, and expects a scope from `Gate.Scope` for the same policy. A scope only narrows the candidates: the gate still decides every row it returns.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/lamassu-go:verify
```

It has no `package.json`. The tests read the test vectors by relative path, and `project.json` lists `@leyman/lamassu-test-vectors` under `implicitDependencies`, so they rerun when the vectors change.
