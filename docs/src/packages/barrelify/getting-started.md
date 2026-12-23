---
description: Install barrelify, opt an index file in, and check barrels in CI.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i -D barrelify
```

```sh [pnpm]
pnpm add -D barrelify
```

```sh [yarn]
yarn add -D barrelify
```

:::

::: tip
Barrelify requires Node.js 24 or later. It installs two equivalent commands, `barrelify` and `barrel`.
:::

## Opt in an index file

Barrelify never creates files. Create the barrel yourself, with `// AUTO-BARREL` as its first line:

```ts
// src/components/index.ts
// AUTO-BARREL
```

Any `index.ts`, `index.tsx`, `index.cts` or `index.mts` can be a barrel. Index files without the marker are left alone, so hand-written barrels can sit next to generated ones. The first line must be exactly that, or `// AUTO-BARREL subdirectories`. Barrelify fails on a marker that is written another way (`//AUTO-BARREL`, or a misspelt `subdirectories`) or is on another line, rather than leave the file as it is.

## Generate barrels

```sh
npx barrelify --write
```

Barrelify searches the current directory and everything below it for marked index files, and rewrites each one to re-export its sibling files, sorted by name (by UTF-16 code unit, so `Zeta.ts` before `alpha.ts`):

```
src/components/
├── Button.tsx
├── button.styles.ts
├── types.d.ts
├── index.ts
└── icons/
    └── ...
```

```ts
// @noErrors
// AUTO-BARREL

export * from './Button.js';
export * from './button.styles.js';
```

- Only `.ts`, `.tsx`, `.cts` and `.mts` files are exported. Declaration files (`.d.ts`, `.d.css.ts`) are skipped.
- `export *` leaves out default exports, and TypeScript reports two files that export the same name as an error (TS2308), so rename one of the exports or `exclude` a file.
- Subdirectories are not exported, unless you [opt in](#subdirectories).
- Files ignored by `.gitignore` (matching case exactly), and everything in `node_modules`, are skipped, and links to directories aren't searched for index files. To leave out other files, such as tests beside components, pass globs to `exclude` (`--exclude '**/*.test.tsx'`).
- Which extensions are exported depends on the package's module system. See [Module systems](/packages/barrelify/guides/module-systems).

The marker is kept, so the next run rewrites the file again. Everything below it is replaced, except that [type-only exports](#type-only-exports) stay type-only. So barrelify fails, before writing anything, when a barrel has a line that it doesn't write itself, such as `export const version = 1;`, `export { default as Foo } from './Foo.js';` or a comment. Put those in another file in the directory, and the barrel exports that. An export of a file that is gone is just removed.

Commit the barrels, like any other source file.

## Type-only exports

To re-export only the types of a file, change its line to `export type *`:

```ts
// @noErrors
// AUTO-BARREL

export * from './Button.js';
export type * from './button.styles.js';
```

Barrelify keeps the line type-only when it rewrites the file, whichever quotes your formatter uses and with or without a semicolon.

## Subdirectories

To also re-export subdirectories, start the barrel with `// AUTO-BARREL subdirectories`. Each subdirectory that has its own index file is exported through it, sorted with the other files:

```ts
// @noErrors
// AUTO-BARREL subdirectories

export * from './Button.js';
export * from './button.styles.js';
export * from './icons/index.js';
```

- Only direct subdirectories are exported, and only through their own index file. To export deeper ones, give `icons/` a `// AUTO-BARREL subdirectories` barrel too.
- The subdirectory's index file doesn't have to be a barrel, and its extension follows the same [module system](/packages/barrelify/guides/module-systems) rules as sibling files.
- Gitignored subdirectories and `node_modules` are skipped, and a line changed to `export type *` stays type-only.

## Check barrels in CI

```sh
npx barrelify
```

Without `--write`, barrelify computes every barrel but writes nothing, prints the barrels that would change, and exits with an error if any would. The error ends with how to update them: run the same command with `--write`.

It also fails when it finds no barrel, as a wrong directory or a missing marker would otherwise look the same as barrels that are up to date. For a script that runs in every package, including those without barrels, add `--unsafe-allow-none`.

Run barrelify before compiling, so the compiler sees up-to-date barrels. In an Nx workspace, a cached target per project does that:

```json
// nx.json
{
    "targetDefaults": {
        "barrelify": {
            "executor": "nx:run-commands",
            "options": {
                "command": "barrelify $(test -n \"$CI\" || echo --write)",
                "cwd": "{projectRoot}"
            },
            "cache": true,
            "inputs": ["{projectRoot}/src/**/*", "{projectRoot}/package.json", { "env": "CI" }],
            "outputs": ["{projectRoot}/src/**/index.?(c|m)ts?(x)"]
        }
    }
}
```

`$(test -n "$CI" || echo --write)` adds `--write` only when `CI` is empty, in a POSIX shell, so the target writes barrels on your machine and checks them in CI. It works in an npm script too. `CI` is an input, so a run that wrote barrels is never replayed as a check that passed.

## Upgrading to 3.0

Barrels are only written with `--write`, or `check: false` from code. Before barrelify 3.0 the command only checked in CI, and `barrelify()` wrote wherever it ran. Both now check everywhere, so a command or script that writes barrels on your machine fails there until it says to write:

- Add `--write` to the command. For one command that writes on your machine and checks in CI, use the shell expression above.
- Pass `check: false` to `barrelify()`. A call with `dryRun: true` needs no change.

`--unsafe-check-in-ci` (`unsafeCheckInCi: true`) keeps the command's old default. It is meant for migrating, and is `unsafe` because what the same command does then depends on where it runs. It can't be combined with `--write`, `--check` or `--ci`.

In CI, a command without a flag keeps checking, and one with `--no-check` or `--no-ci` keeps writing. The exception is `--dry-run` without `--check`, which used to check in CI. It now prints what would change and passes, so add `--check` if CI relied on it.

## Next steps

- [Module systems](/packages/barrelify/guides/module-systems): which files an ESM or CommonJS barrel exports, and with which extension.
- [API and CLI reference](/packages/barrelify/reference/api): every option, and running barrelify from code.
