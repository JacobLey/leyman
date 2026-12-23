<div style="text-align:center">

# trusted-tsc

Run TypeScript 7.1's tsc with only the content mappers you trust, each in Node's permission sandbox.

</div>

TypeScript 7.1's content mappers let `tsc` type an import of a file that isn't TypeScript, like an OpenAPI document, by sending its contents to a mapper process. `tsc` only starts those processes with `--runExternalCode`, and that flag runs every content mapper a tsconfig names, including one that an `extends` brings in. TypeScript has no allowlist for them.

`trusted-tsc` is a wrapper around `tsc` that passes `--runExternalCode` only once every mapper is listed in your `package.json`, so adding one is a reviewed change. A mapper that isn't on the list never starts, and that is the protection: list only packages you would run anyway, as you would any other dev dependency.

Each mapper on the list then runs under Node's permission model, which limits what a mistake in it, or in one of its dependencies, can reach. It isn't a barrier to a mapper written to get past it: see [the sandbox](#the-sandbox).

`trusted-tsc -p test` takes `tsc`'s arguments, runs the native `tsc`, and exits with its code. A project without content mappers runs as plain `tsc`, with your whole environment. For CI, `trusted-tsc --check` refuses the same mappers without running `tsc`. It has no dependencies.

It requires TypeScript 7.1 (`typescript@7.1.0-beta` or later), whose content mappers may still change before the stable release. The package is private for now, and not on npm yet.

## Contents

- [Example](#example)
- [Usage](#usage)
- [The sandbox](#the-sandbox)
- [Limitations](#limitations)
- [Also See](#also-see)

## Example

List the content mappers you trust in the `package.json` of the project that uses them:

```json
{
    "devDependencies": {
        "genever-content-mapper": "^1.0.0",
        "typescript": "7.1.1-rc"
    },
    "trustedContentMappers": ["genever-content-mapper"]
}
```

Register them in `tsconfig.json` as usual:

```json
{
    "compilerOptions": { "strict": true },
    "contentMappers": [{ "package": "genever-content-mapper", "extensions": [".openapi.yaml"] }]
}
```

Then run `trusted-tsc` wherever you'd run `tsc`, without `--runExternalCode`:

```sh
trusted-tsc -p .
```

A mapper that isn't listed stops it before `tsc` runs:

```
trusted-tsc: Content mapper 'other-mapper' isn't trusted: add it to trustedContentMappers in the package.json of /repo/app.
```

## Usage

`trusted-tsc [--check] [tsc arguments]`

It reads the project's tsconfig (from `-p`/`--project`, or `tsconfig.json` in the working directory) and the `contentMappers` in it. Then it checks each mapper:

- It is named in `trustedContentMappers`, in the `package.json` nearest the tsconfig.
- It is installed where TypeScript resolves it from (the project's `node_modules`, or one above it).
- Its `typescript.contentMapper.exec` is `node` and a script, such as `["node", "bin.mjs"]`. An option before the script is refused, since one can replace the sandbox.

Mappers have to be in the project's own tsconfig. That list replaces any it inherits, so it is all that runs. A mapper that only an `extends` brings in doesn't run, trusted or not: `tsc` fails and names the tsconfig it is in. Copy the entry into your own tsconfig to use it.

If they all pass, it runs `tsc` with `--runExternalCode`, in the sandbox. With `--check`, it lists the mappers instead of running `tsc`:

```
genever-content-mapper@1.0.0: trusted, sandboxed
1 content mappers in /repo/app/tsconfig.json
```

It runs the `tsc` executable of the project's TypeScript, which is the dependency (or devDependency) in that `package.json` that is the `typescript` package, 7.1 or later, under any name.

`--check` also fails for a tsconfig that `extends` another without a `contentMappers` of its own. `tsc` wouldn't run an inherited mapper, but an editor would. Set `"contentMappers": []` if it has none.

It refuses arguments that could make `tsc` read another tsconfig than the one it checked, and exits with `1`:

- `--runExternalCode`, which the allowlist replaces.
- `--build`. Run each project with `-p`, in dependency order.
- `--watch`, in a project with mappers, since `tsc` would run one added to the tsconfig later.
- `@file`, a file of more arguments, and a second `-p`.

Otherwise it exits with `tsc`'s code.

## The sandbox

The allowlist decides which code runs. The sandbox only makes the code you decided to run less able to do harm by accident: a mapper that writes a cache into your project, sends telemetry, or logs the environment fails instead.

Node is clear that its permission model "does not protect against malicious code", and is a "seat belt" for code you trust ([Node's documentation](https://nodejs.org/docs/latest-v26.x/api/permissions.html)). A compromised release of a mapper on your list may find a way around it, so review updates to mappers as you would any package that runs on your machine. To contain code you don't trust, run the build in a container or virtual machine.

`trusted-tsc` runs `tsc` with `NODE_OPTIONS` set to `--permission`, and `tsc` passes its environment to the mapper processes it starts. In them:

- `node:fs` reads only the directories the mappers need: each mapper's package, each of its dependencies (including optional and peer ones), and, for a dependency installed as a link (as pnpm does), the directory holding the link, and that of any link it leads through. The mappers of a project share these. TypeScript sends a mapper each file's contents, so it never needs to read your project.
- Nothing can write files, use the network, or start processes, worker threads, native addons or WASI.
- `node:sqlite` is turned off, as its databases aren't in the permission model: with it, a mapper could read and write files anywhere.
- The only environment variables are `tsc`'s color settings (`TERM`, `COLORTERM`, `NO_COLOR`, `FORCE_COLOR`), `TMPDIR`, `TZ`, the Go runtime's `GOGC`, `GOMAXPROCS` and `GOMEMLIMIT` (`tsc` is written in Go), a `PATH` of the directory of the `node` that runs `trusted-tsc`, and `NODE_OPTIONS`. `tsc` runs with only these too, so a token or key in your shell or CI job isn't in a mapper's environment. Your own `NODE_OPTIONS` aren't passed on.

It runs the native `tsc` executable directly, since the `tsc` command is a Node script, which the sandbox would stop.

## Limitations

- Node follows a symbolic link in a directory it may read, wherever it leads. npm leaves links out of the packages it publishes, but one installed from git or a folder can have them.
- Only Node mappers can run. A mapper run by anything other than `node` is refused, since nothing would sandbox it.
- Editors aren't covered. The language server runs mappers itself, and they are gated by workspace trust and its content mapper permission instead of by `trusted-tsc`. `--check` in CI catches a mapper an editor would run.
- It only works on Linux and macOS, since it doesn't look for `tsc.exe` yet.
- It checks one project at a time. There is no `--build`, and only `contentMappers` of the project itself (not of its references) are checked.

## Also See

- [`genever-content-mapper`](../genever-content-mapper/): types an imported OpenAPI document or JSON Schema, and is built to run in this sandbox.
