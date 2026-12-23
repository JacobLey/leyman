---
description: Describe generated files in a module, and write or check them with the load-populate-files CLI.
---

# Config modules and the CLI

`load-populate-files` loads the files to write from a module, and passes them to [`populateFiles`](/packages/populate-files/reference/api#populatefiles-params-options). The module holds only _what_ to generate; the CLI (or a script, or an Nx target) decides where and when.

::: code-group

```sh [npm]
npm i -D load-populate-files
```

```sh [pnpm]
pnpm add -D load-populate-files
```

```sh [yarn]
yarn add -D load-populate-files
```

:::

## Write a config module

The module's default export is one file, or an array of them, with the same params as [`populateFile`](/packages/populate-files/reference/api#params). Use `satisfies` to check it at compile time:

```ts
// src/file-content.ts
import type { PopulateFileParams } from 'load-populate-files';

const routes = ['/', '/about', '/blog'];

export default [
    { filePath: 'routes.json', content: routes },
    {
        filePath: 'sitemap.txt',
        content: `${routes.map(route => `https://example.com${route}`).join('\n')}\n`,
    },
] satisfies PopulateFileParams[];
```

The module is loaded with `import()`, so it must be a module Node can run. Node 24 runs a `.ts` file directly by [stripping its types](https://nodejs.org/api/typescript.html#type-stripping), as long as it only uses TypeScript syntax that can be erased (no `enum`, for example), imports other TypeScript files by their `.ts` path, and isn't inside `node_modules`. Otherwise, point the CLI at the compiled file. Anything the module imports runs as usual, so it can build content from your own code. For example, [nx-lifecycle](/packages/nx-lifecycle/) writes its JSON Schemas from the [Juniper](/packages/juniper/) schemas it validates with, so the published schema can't drift from the code.

A module that has no default export, or whose default export isn't a valid config, fails with a `LoadPopulateFilesError` saying so, with a line for each problem at its entry, such as `- [1].filePath: must have required property 'filePath'`. A field that isn't one of the [params](/packages/populate-files/reference/api#params) is a problem too, so a misspelled `signed` can't write an unsigned file. The CLI prints it without a stack trace, and exits with code 1.

## Run the CLI

```sh
npx load-populate-files --file-path ./dist/file-content.js --target-dir ./generated --write
```

File paths in the config are resolved from `--target-dir`, which is resolved from `--cwd`. Commit the files, and run the command without `--write` in CI. It then writes nothing, and fails if any file is out of date:

```sh
npx load-populate-files --file-path ./dist/file-content.js --target-dir ./generated
```

See the [CLI reference](/packages/populate-files/reference/cli) for every flag.

## From code

```ts
import { loadAndPopulateFiles } from 'load-populate-files';

const results = await loadAndPopulateFiles(
    { filePath: './dist/file-content.js' },
    {
        check: false,
        targetDir: './generated',
        manifest: './generated/.generated.json',
        clean: true,
    }
);
```

It takes the same [options](/packages/populate-files/reference/api#options) as `populateFiles`, and returns its results.

## In an Nx workspace

Run it as a cached target after the module is compiled, and before anything that reads the output:

```json
// nx.json
{
    "targetDefaults": {
        "populate-files": {
            "executor": "nx:run-commands",
            "options": {
                "command": "load-populate-files --file-path ./dist/file-content.js --target-dir ./out --manifest ./out/.generated.json --clean $(test -n \"$CI\" || echo --write)",
                "cwd": "{projectRoot}"
            },
            "dependsOn": ["build"],
            "cache": true,
            "inputs": ["{projectRoot}/src/**/*", "{projectRoot}/out/**/*", { "env": "CI" }],
            "outputs": ["{projectRoot}/out"]
        }
    }
}
```

`$(test -n "$CI" || echo --write)` adds `--write` only when `CI` is empty, in a POSIX shell, so the target writes files on your machine and checks them in CI. The files and `CI` are inputs too, so a run that wrote files is never replayed as a check that passed, and a hand edit runs the target again.

With [nx-lifecycle](/packages/nx-lifecycle/), bind the target to a stage instead of writing `dependsOn` by hand. See [Stages and hooks](/packages/nx-lifecycle/guides/stages-and-hooks).

The [manifest](/packages/populate-files/guides/manifest) lets `--clean` share `out/` with other files, and catches hand edits to the JSON. Exclude it from the published package, e.g. with `"!out/.generated.json"` in `package.json` `files`.
