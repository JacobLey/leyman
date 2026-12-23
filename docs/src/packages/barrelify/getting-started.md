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

Any `index.ts`, `index.tsx`, `index.cts` or `index.mts` can be a barrel. Index files without the marker are left alone, so hand-written barrels can sit next to generated ones. The first line must be exactly that, or `// AUTO-BARREL subdirectories`: barrelify fails on any other line that starts with the marker, so a misspelt `subdirectories` can't silently drop exports.

## Generate barrels

```sh
npx barrelify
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

The marker is kept, so the next run rewrites the file again. Anything else you write in a barrel is replaced, except for [type-only exports](#type-only-exports).

Commit the barrels, like any other source file.

## Type-only exports

To re-export only the types of a file, change its line to `export type *`:

```ts
// @noErrors
// AUTO-BARREL

export * from './Button.js';
export type * from './button.styles.js';
```

Barrelify keeps the line type-only when it rewrites the file.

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
npx barrelify --ci
```

`--ci` computes every barrel without writing, prints the barrels that would change, and exits with an error if any would. It is on by default when barrelify detects CI (with [ci-info](https://www.npmjs.com/package/ci-info)), so a plain `barrelify` in a CI script checks rather than writes.

Run barrelify before compiling, so the compiler sees up-to-date barrels. In an Nx workspace, a cached target per project does that, and checks instead of writing in CI:

```json
// nx.json
{
    "targetDefaults": {
        "barrelify": {
            "executor": "nx:run-commands",
            "options": {
                "command": "barrelify",
                "cwd": "{projectRoot}"
            },
            "cache": true,
            "inputs": ["{projectRoot}/src/**/*", "{projectRoot}/package.json"]
        }
    }
}
```

## Next steps

- [Module systems](/packages/barrelify/guides/module-systems): which files an ESM or CommonJS barrel exports, and with which extension.
- [API and CLI reference](/packages/barrelify/reference/api): every option, and running barrelify from code.
