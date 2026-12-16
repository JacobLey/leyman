# lamassu-go

Go implementation of [lamassu](../), written from the [specification](../ts/SPEC.md) rather than translated from the TypeScript source, and tested against the shared [test vectors](../test-vectors/). It is in progress, and not published yet.

## Scopes

`Gate.Scope` returns a `Scope`, SPEC.md's filter for the rows a request may see, with its fields exported so an app can write its own translator. `PostgresTranslator` turns one into SQL, and expects a scope from `Gate.Scope` for the same policy. A scope only narrows the candidates: the gate still decides every row it returns.

## Writes

`Gate.Authorize` and `Gate.AuthorizeMany` decide a write and return an `Approval`. The gate never writes itself: `Gate.Apply` hands your applier the rows it decided on, then checks every column of what the applier reports writing against them, so a write that isn't the one approved fails. After `Apply` or `UnsafeRawWrite` the gate is spent and every later call fails, because the write may have changed what the gate remembers.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/lamassu-go:verify
```

It has no `package.json`. The tests read the test vectors by relative path, and `project.json` lists `@leyman/lamassu-test-vectors` under `implicitDependencies`, so they rerun when the vectors change.
