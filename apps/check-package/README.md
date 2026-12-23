<div style="text-align:center">

# @leyman/check-package

Check an npm package as it would be published, running publint, Are The Types Wrong, a strict typecheck of its declarations, and checks of its Node.js support floor and published files.

[![npm package](https://badge.fury.io/js/@leyman%2Fcheck-package.svg)](https://www.npmjs.com/package/@leyman/check-package)
[![License](https://img.shields.io/npm/l/@leyman/check-package.svg)](https://github.com/JacobLey/leyman/blob/main/apps/check-package/LICENSE)

</div>

A package can build and pass its tests, and still be broken once it is published. An entry point might not exist, its types might be wrong under one of the module resolutions, or a new folder might be missing from `files`.

`check-package` is a CLI that packs the package with your package manager (pnpm or npm) and checks the tarball, so `workspace:` and `catalog:` versions and `files` are what npm will get. On that tarball it runs publint and Are The Types Wrong, which check that the entry points exist, are well formed, and resolve to types under the module resolutions you support (the `strict`, `node16` or `esm-only` profile).

It adds a few checks of its own:

- The published `.d.ts` files are type-checked with `strict` and `skipLibCheck: false`, which many consumers leave on `true`, so their errors would first show up in someone else's build. An error that a `@ts-expect-error` hid in the source fails here.
- Every module that the published JavaScript and `.d.ts` files import must be published too, or be in the package's dependencies. In the workspace an import of a `devDependency`, or of a file that `files` leaves out, works.
- `engines.node` must name a floor (like `>=22`), the installed `@types/node` must match it, and every runtime dependency must support it.
- Each peer range must fit inside the range that every runtime dependency peering the same package declares, so users can't install a version one of those dependencies doesn't support.
- Every top-level path that Git doesn't ignore must be either published or on a list of paths that never are, so a new `data/` folder can't be forgotten in `files`.
- The README must fit on npm, which shows only its first 65,536 characters.

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [CLI](#cli)
- [API](#api)
- [Compared to alternatives](#compared-to-alternatives)

## Install

```sh
npm i -D @leyman/check-package
```

The declarations check runs your own `tsc`, so install `typescript` too: `npm i -D typescript` installs TypeScript 7, and TypeScript 6 works as well. The declarations are checked with that version, so to check them on the oldest TypeScript you support, pass its `tsc` (`--tsc`).

## Example

```sh
cd packages/my-package
check-package --profile esm-only
```

```text
attw "." (node16-cjs): ⚠️ A `require` call resolved to an ESM JavaScript file, which is an error in Node and some bundlers. ...
files: "data" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).
```

It exits with 1 when it finds a problem, so it fails a CI step. When the check itself can't run (no package directory or `package.json`, no lockfile, no `tsc`, or packing fails), it prints why and exits with 1 too.

## Usage

Run it from the package's directory, or pass `--cwd`. Build the package first, since it checks what is built. It runs on Node.js 22.12 or later, and the API is ESM only.

The workspace root is the nearest directory with a lockfile, from the package up, and the lockfile says which package manager packs the package (`pnpm-lock.yaml` for pnpm, `package-lock.json` or `npm-shrinkwrap.json` for npm). Yarn and Bun aren't supported for packing; pass `--root` and `--pack-with` to use pnpm or npm in such a workspace.

What it checks, in order of what it prints:

| Check               | Fails when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Support floor       | `engines.node` is missing, or has no oldest version (`*`); the installed `@types/node`'s major version isn't that of the oldest version (22 for `^22.13.0 \|\| >=24`); a runtime dependency (`dependencies`, peers, optional) isn't installed, or its `engines.node` doesn't allow the oldest version the package's does; with `--floor-tsconfig`, `tsconfig.json` doesn't extend the floor's config.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Peer ranges         | A peer range isn't a version range, or allows a version outside the range a runtime dependency (`dependencies`, peers, optional) declares for the same peer, read from the installed copy with `workspace:` ranges resolved as pnpm publishes them; or such a dependency isn't installed, or its range can't be resolved. With pnpm, the workspace's exceptions for exactly that dependency and peer count as declared: a version `peerDependencyRules.allowedVersions` allows (`"<dependency>><peer>": "<range>"`), and a range an [override](https://pnpm.io/settings#overrides) puts in place of the declared one (`"<dependency>><peer>:peer": "<range>"`, or `"-"` to remove the peer). Each range they settle is printed as a note, naming the dependency, its declared range and the exception. |
| Published files     | A top-level path that `.gitignore` files from the root down don't ignore (as in Git, the deepest matching rule decides, and case matters) is neither in the tarball nor on the paths never published, or is on that list and published. A directory that holds nothing for Git to track isn't checked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| README              | `README.md` is longer than the 65,536 characters npm keeps of it, counted in Unicode code points as npm does. The size is printed to the nearest thousand, so that an [accepted](#accept-a-known-problem) one survives small edits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| publint             | publint, in strict mode, reports an error or a warning. Its suggestions are printed and don't fail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Are The Types Wrong | An entry point has a problem under a resolution of the profile, or the package has no types. An entry point that is neither code nor JSON (`./styles.css`) isn't checked, nor is a package with nothing to import, such as only a `bin`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Imports             | A module imported by a `.js` or `.d.ts` file isn't there once the package is installed. A relative import, or one that the `imports` of `package.json` maps, must be a published file. Any other must be in `dependencies`, `peerDependencies` or `optionalDependencies` (or `@types/<name>`, for a `.d.ts` file), the package itself, or a Node.js module. It follows the imports from the entry points, so a published test or example isn't checked. A module loaded in a `try` with a `catch`, or by an `import()` with its failure handled, may be missing.                                                                                                                                                                                                                                       |
| Declarations        | `tsc --strict --skipLibCheck false` reports an error in one of the package's published `.d.ts` files (errors in dependencies' are not the package's to fix), or about the check itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

A package with no entry point (none of `main`, `exports`, `bin`, `module`, `types` or `typings`, and no root `index.js`, `index.json` or `index.node`, which Node.js loads without a `main`) publishes only files read by path, like a package of shared configs. It is checked as files only: the published files, the README, publint and its peer ranges. There are no types for Are The Types Wrong to resolve, no declarations to compile, and no code for Node.js to run, so it needs no `engines.node`, and `@types/node` and `--floor-tsconfig` aren't checked. If it does name a floor, its runtime dependencies must support it.

Paths never published, by default: `.gitignore`, `.npmignore`, `CHANGELOG.md`, `UPGRADING.md`, `biome.json`, `eslint.config.js`, `project.json`, `src`, `test`, `tsconfig.json` and `types.d.ts`, and for a package that is its own repository, `.github` and `pnpm-workspace.yaml`. Add others with `--not-published`. What npm and pnpm never pack, even when `files` lists it (`.git`, `.npmrc`, `node_modules` and the lockfiles `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` and `bun.lockb`), isn't checked.

## CLI

```sh
check-package [options]
```

| Option             | Default                               | Description                                                                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--cwd`            | `.`                                   | The package directory.                                                                                                                                                                                                                                                                     |
| `--root`           | the nearest directory with a lockfile | The workspace root: where `.gitignore` files start to apply, and what a relative `--floor-tsconfig` starts from.                                                                                                                                                                           |
| `--pack-with`      | the root lockfile's                   | `pnpm` or `npm`.                                                                                                                                                                                                                                                                           |
| `--profile`        | `strict`                              | The resolutions every entry point must work under, named as in Are The Types Wrong's CLI: `strict` (`node10`, `node16` CommonJS and ESM, `bundler`), `node16` (without `node10`) or `esm-only` (`node16` ESM and `bundler`).                                                               |
| `--not-published`  | —                                     | A top-level path that is never published, besides the defaults. Repeatable.                                                                                                                                                                                                                |
| `--floor-tsconfig` | —                                     | The config `tsconfig.json` must extend, with `{major}` for the floor: a package specifier, matched as written (`@leyman/configs/tsconfig.node-{major}.json`), or a path relative to the root starting with `./` or `../` (`./configs/tsconfig.node-{major}.json`). Not checked without it. |
| `--tsc`            | the nearest `node_modules/.bin/tsc`   | Path of `tsc`.                                                                                                                                                                                                                                                                             |
| `--accept`         | —                                     | Path of a JSON file of [problems to accept](#accept-a-known-problem).                                                                                                                                                                                                                      |

When every Node.js version `engines.node` allows can `require()` an ES module (`>=22.12.0`, or `^20.19.0`), CommonJS loads the package through `exports`, so no profile checks `node10`, or reports a `require` that resolves to ESM. The rest of `node16` CommonJS is still checked.

### Accept a known problem

Some problems are how a package is meant to be: it publishes `src` for its source maps to point to, or it is plain JavaScript with no types. List each one in a JSON file, exactly as it is printed, with the reason:

```json
[
    {
        "problem": "files: \"src\" is published, but should never be. Remove it from \"files\" in package.json.",
        "reason": "The source maps point to it"
    }
]
```

```sh
check-package --accept check-package.json
```

An accepted problem is printed with its reason, and doesn't fail the check. Any other problem still does, and so does an accepted one that isn't found, so an exception goes when the problem does. The file can be in the package's directory, where it counts as never published.

## API

### `checkPackage(options?)`

The same check, without printing.

```ts
import { checkPackage } from '@leyman/check-package';

const { problems, suggestions } = await checkPackage({ cwd: 'packages/my-package', profile: 'esm-only' });
```

| Option          | Type                                 | Default                               | Description                                                                  |
| --------------- | ------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------- |
| `cwd`           | `string \| URL`                      | `process.cwd()`                       | The package directory.                                                       |
| `root`          | `string \| URL`                      | the nearest directory with a lockfile | As `--root`.                                                                 |
| `packWith`      | `'npm' \| 'pnpm'`                    | the root lockfile's                   | As `--pack-with`.                                                            |
| `profile`       | `'strict' \| 'node16' \| 'esm-only'` | `'strict'`                            | As `--profile`.                                                              |
| `notPublished`  | `readonly string[]`                  | `[]`                                  | Paths never published, besides `defaultNotPublished`.                        |
| `floorTsconfig` | `string`                             | —                                     | As `--floor-tsconfig`.                                                       |
| `tsc`           | `string \| URL`                      | the nearest installed                 | As `--tsc`.                                                                  |
| `accept`        | `readonly AcceptedProblem[]`         | `[]`                                  | [Problems to accept](#accept-a-known-problem), each a `{ problem, reason }`. |

**Returns** `Promise<{ problems: readonly string[]; suggestions: readonly string[]; filesOnly: boolean }>`: each problem as the CLI prints it, publint's suggestions, the notes of the peer ranges check and the accepted problems, and whether the package has no entry point, so was checked as files only.

**Rejects** with a `CheckPackageError` when the check itself can't run: `CheckPackageDirectoryError` when the package directory doesn't exist, or its `package.json` is missing or isn't a JSON object; `CheckPackageRootError` when no lockfile is found, the package isn't inside `root`, or the package manager can't be told; `CheckPackageTscError` when the package publishes declarations and no `tsc` is found, or `tsc` can't be run (it isn't at the path given, prints no version, or fails without reporting errors, as when it crashes or is killed); `CheckPackagePackError` when packing fails: the package manager isn't installed, or its `pack` exits with an error (the error from Node.js's `execFile` is its `cause`) or writes no tarball. The CLI also prints a `CheckPackageAcceptError` when the `--accept` file can't be read or isn't a list of problems with reasons. Problems with the package are returned in `problems` instead of thrown.

### Also exported

- `defaultNotPublished`: the paths never published by default.
- `profiles`: each profile's resolution kinds, and the `Profile` type.
- `packManagers`: `['npm', 'pnpm']`, and the `PackWith` type.
- The `AcceptedProblem` type, the `checkPackage` option and result types, and every error class.

## Compared to alternatives

- [publint](https://www.npmjs.com/package/publint) and [`@arethetypeswrong/cli`](https://www.npmjs.com/package/@arethetypeswrong/cli): this runs both on one tarball, and adds the declarations typecheck, the imports, the support floor and the published files check.
- `npm pack --dry-run`: lists what is published, for a person to read. check-package fails on what shouldn't be there or is missing.
