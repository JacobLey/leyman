# lamassu-go

Go implementation of [lamassu](../), written from the [specification](../ts/SPEC.md) rather than translated from the TypeScript source, and tested against the shared [test vectors](../test-vectors/). It is in progress, and not published yet.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/lamassu-go:verify
```

It has no `package.json`. The tests read the test vectors by relative path, and `project.json` lists `@leyman/lamassu-test-vectors` under `implicitDependencies`, so they rerun when the vectors change.
