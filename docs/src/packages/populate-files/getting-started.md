---
description: Install populate-files, write a generated file, and check it in CI.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i -D populate-files
```

```sh [pnpm]
pnpm add -D populate-files
```

```sh [yarn]
yarn add -D populate-files
```

:::

::: tip
populate-files requires Node.js 24 or later, and is ESM only. From CommonJS, load it with a dynamic import: `const { populateFiles } = await import('populate-files');`.

To run it from the command line instead of a script, install [`load-populate-files`](/packages/populate-files/guides/config-modules) too.
:::

## Write files

```ts
import { populateFiles } from 'populate-files';

await populateFiles(
    [
        { filePath: 'config.json', content: { port: 8080, hosts: ['a', 'b'] } },
        { filePath: 'banner.txt', content: 'Hello!\n' },
    ],
    { check: false, targetDir: './generated' }
);
```

- `check: false` is what writes the files. Without it, `populateFiles` only [checks](#check-files-in-ci) that they are up to date.
- `filePath` is resolved from `targetDir`, which is resolved from `cwd` (the current directory by default). Missing directories are created.
- A string or a `Uint8Array` is written as is. Any other object is serialized as JSON indented by 2 spaces with a trailing newline, then formatted with your project's Biome or Prettier config, if either is installed, as a file of that name. An object that JSON would lose part of, such as one with a `Map` or `NaN` in it, [fails](/packages/populate-files/reference/api#object-content). `content` can also be a `Promise` of any of these.
- A file whose content is already the same isn't written again, so its modification time doesn't change. Text is the same when the file only has `\r\n` line breaks where the content has `\n`, as Git checks files out on Windows with `core.autocrlf`. Bytes must match exactly.

Commit the generated files, like any other source file.

## Check files in CI

Without `check: false`, `populateFiles` computes every file and writes none, and fails if any would be created or changed:

```
PopulateFilesCheckError: File /repo/generated/config.json not up to date. Reason: content-changed (line 3: expected "  \"port\": 8080", found "  \"port\": 3000"). Pass `check: false` to write the changes.
```

That is the default everywhere. For one script that writes files on your machine and checks them in CI, use [ci-info](https://www.npmjs.com/package/ci-info) to tell which it is:

```ts
import { isCI } from 'ci-info';
import { populateFiles } from 'populate-files';

await populateFiles(
    [{ filePath: 'config.json', content: { port: 8080, hosts: ['a', 'b'] } }],
    { check: isCI, targetDir: './generated' }
);
```

Run it in CI, and a file that someone forgot to regenerate fails the build. To have the command say what it does instead, set `check: !process.argv.includes('--write')`, and run the script with `--write` to update the files.

### Upgrading to 3.0

Files are only written with `check: false`, or `--write` on the command line. Before populate-files 3.0 (and load-populate-files 3.0), `check` defaulted to whether the script runs in CI. It is now on everywhere, so a script or command that writes files on your machine fails there until it says when to write:

- `check: isCI`, as above, keeps what it did.
- `check: false` always writes, for a script that never runs in CI, or has to write there.
- `load-populate-files` takes `--write`. For [one command that does both](/packages/populate-files/reference/cli), add it only outside of CI.

`unsafeCheckInCi: true` (`--unsafe-check-in-ci`) also keeps the old default, without importing anything. It is meant for migrating, and is `unsafe` because what the same call or command does then depends on where it runs. It can't be combined with `check` or its flags.

In CI, a script or command that doesn't say keeps checking, and one with `check: false`, `--no-check` or `--no-ci` keeps writing. The exception is `dryRun: true` (`--dry-run`) without `check`, which used to check in CI. It now only returns what would be written, and passes, so add `check: true` (`--check`) if CI relied on it.

The other changes in 3.0 are in [UPGRADING.md](https://github.com/JacobLey/leyman/blob/main/apps/populate-files/ts/UPGRADING.md).

## Remove files that are no longer generated

With `clean: true` and a [manifest](/packages/populate-files/guides/manifest), `populateFiles` also removes the files a previous run wrote that this one doesn't, so renaming or dropping a file doesn't leave the old one behind. Removed files are reported after the written ones, sorted by path. In `check` mode, a file it would remove fails the check (`Reason: stale-file`).

`clean` without a `manifest` throws a `TypeError`, since nothing would tell generated files from the rest of `targetDir`. On a directory that holds nothing but generated files, `unsafeCleanUnlisted: true` removes every file in it that the run didn't write instead.

## Next steps

- [Config modules and the CLI](/packages/populate-files/guides/config-modules): describe files in a module, and write them with `load-populate-files`.
- [Signed files](/packages/populate-files/guides/signed-files): detect hand edits, and leave parts of a file for people to edit.
- [Manifest](/packages/populate-files/guides/manifest): detect edits to JSON files, and `clean` safely.
- [API reference](/packages/populate-files/reference/api): every option, result and error.
