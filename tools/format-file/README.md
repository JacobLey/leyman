<div style="text-align:center">

# format-file

Format files and text with Biome or Prettier, whichever the project uses.

[![npm package](https://badge.fury.io/js/format-file.svg)](https://www.npmjs.com/package/format-file)
[![License](https://img.shields.io/npm/l/format-file.svg)](https://github.com/JacobLey/leyman/blob/main/tools/format-file/LICENSE)

</div>

Generated code and config files are often checked into version control, so they should follow the repository's formatting rules like the rest of the code. `format-file` formats them with the project's own [Biome](https://biomejs.dev/) or [Prettier](https://prettier.io/) setup, whichever is installed and configured. It can format files in place, or format a string of text and return the result.

If no formatter is installed, or the formatter ignores or doesn't support a file, the content is left as it was. If the formatter fails on the input (a syntax error, say, or an invalid config), the promise rejects with a `FormatFileError`, and if the formatter asked for by name isn't installed, with a `FormatterNotInstalledError` (see [Usage](#usage)).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [formatFile](#formatfilefilepath-options)
  - [formatFiles](#formatfilesfilepaths-options)
  - [formatText](#formattextcontent-options)
  - [FormatFileError](#formatfileerror)
  - [FormatterNotInstalledError](#formatternotinstallederror)
- [Migrating from 1.x](#migrating-from-1x)

## Install

```sh
npm i format-file
```

Both `@biomejs/biome` and `prettier` are optional peer dependencies. Install at least one:

```sh
npm i @biomejs/biome   # recommended (default in this monorepo)
npm i prettier
```

## Example

```ts
import { formatFile, formatText } from 'format-file';

// Format a file in-place
await formatFile('./generated.ts');
// ./generated.ts is now formatted per your biome/prettier config

// Format a raw text body as JSON
const result = await formatText(
    `{     "abc":123   ,\n     "efg":\n              456}`,
    { ext: '.json' }
);
// With Biome's or Prettier's default settings, result === '{ "abc": 123, "efg": 456 }\n'
```

## Usage

`format-file` is an ESM module, and requires Node.js 24 or later. It _must_ be `import`ed. To load from a CJS module, use dynamic import: `const { formatFile } = await import('format-file');`.

Without `formatter` (`'inherit'`, the default), if neither biome nor prettier is installed, files and text are left unchanged. Naming a formatter (`formatter: 'biome'` or `'prettier'`) asks for that one, so if it isn't installed, the promise rejects with a [`FormatterNotInstalledError`](#formatternotinstallederror) naming the package to install. A file that does not exist is left unchanged too, as is a file the formatter's own ignore settings exclude, and a file it doesn't support (such as `.less` for Biome), and with `formatText`, text whose language Biome's config turns formatting off for (`json.formatter.enabled: false`, say). None of these is reported. Since the output may not be formatted at all, it is best to generate reasonable output to begin with (for example `JSON.stringify(data, null, 2)`).

When the formatter fails, such as on a syntax error or an invalid config, the promise rejects with a [`FormatFileError`](#formatfileerror). The formatter may already have written the other files it was given. A project can still ask Biome to format files with syntax errors (`formatter.formatWithErrors`), and then they don't fail.

Every file passed is formatted, even when `.gitignore` lists it, since generated files are often ignored. Biome runs with its VCS integration off and Prettier reads only `.prettierignore`, so each formatter's own ignore settings (Biome's `files.includes`, `.prettierignore`) still apply. Prettier also skips files in `node_modules` and version control directories (`.git`...), as its CLI does.

Without `formatter` (`'inherit'`), one installed formatter is used: one with a config file found (`biome.json`/`biome.jsonc`, also with a leading `.`, in or above `cwd`, or a Prettier config) first, then `biome` before `prettier`. The others are not run, even if it fails, so a file is never formatted in a style the project didn't choose. Only Prettier formats Markdown (`.md`, `.markdown`), because Biome formats YAML frontmatter as a heading unless a project opts in with `markdown.parser.frontmatter`. Without Prettier, Markdown is left unchanged. Biome runs as a child process. Prettier runs in the calling process: it is imported on first use, so a project that only uses Biome never loads it, and each call reads its configuration (and `.editorconfig`) as it is at the time. Which formatters are installed and configured is determined once per process for each `cwd`. Both are resolved as peer dependencies of `format-file`, so install them where `format-file` is installed.

## API

### `formatFile(filePath, options?)`

Formats a file in-place according to the project's formatter configuration.

**Parameters**

| Parameter  | Type                   | Default | Description                                                    |
| ---------- | ---------------------- | ------- | -------------------------------------------------------------- |
| `filePath` | `string`               | —       | Required. Path to the file. Relative paths resolve from `cwd`. |
| `options`  | `FileFormatterOptions` | `{}`    | Optional. See [FileFormatterOptions](#fileformatteroptions).   |

**Returns** `Promise<void>` — resolves when the file has been formatted and written. Rejects with a [`FormatFileError`](#formatfileerror) if the formatter fails, or a [`FormatterNotInstalledError`](#formatternotinstallederror) if the `formatter` named isn't installed.

<!-- twoslash
import { formatFile } from 'format-file';
declare const projectRoot: string;
-->

```ts
await formatFile('./src/generated.ts');
await formatFile('./config.json', { formatter: 'prettier' });
// With the config of another project, whose root is `projectRoot`
await formatFile('src/generated.ts', { cwd: projectRoot });
```

#### FileFormatterOptions

Exported as a type: `import type { FileFormatterOptions } from 'format-file'`.

| Option           | Type                                 | Default         | Description                                                                                                                                                                          |
| ---------------- | ------------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `formatter`      | `'biome' \| 'prettier' \| 'inherit'` | `'inherit'`     | Formatter to use. `'inherit'` uses the most preferred installed formatter, or none (see [Usage](#usage)). A named one must be installed.                                             |
| `cwd`            | `string`                             | `process.cwd()` | Directory the formatter's config is found from (in it or above), where Biome runs, and which relative paths resolve from. Pass the project's root when formatting it from elsewhere. |
| `unsafeFallback` | `boolean`                            | `false`         | Try the next formatter when one fails, and resolve even if they all fail. Only for the 1.x behavior (see [Migrating](#migrating-from-1x)).                                           |

---

### `formatFiles(filePaths, options?)`

Formats a set of files in-place. Equivalent to calling `formatFile` on each path.

**Parameters**

| Parameter   | Type                   | Default | Description                                                                                  |
| ----------- | ---------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `filePaths` | `readonly string[]`    | —       | Required. List of file paths. Relative paths resolve from `cwd`. An empty list does nothing. |
| `options`   | `FileFormatterOptions` | `{}`    | Optional. Same options as [`formatFile`](#formatfilefilepath-options).                       |

**Returns** `Promise<void>` — resolves when all files have been formatted and written. Rejects with a [`FormatFileError`](#formatfileerror) if the formatter fails, or a [`FormatterNotInstalledError`](#formatternotinstallederror) if the `formatter` named isn't installed.

<!-- twoslash
import { formatFiles } from 'format-file';
-->

```ts
await formatFiles(['./src/generated.ts', './src/other.ts']);
```

---

### `formatText(content, options?)`

Formats a raw text string as if it were a file in `cwd`, so the project's formatter configuration applies, and returns the formatted result. If no formatter is installed (and none is named), the text is returned unchanged.

The text is formatted by its extension only, or by its name when `fileName` gives one: settings matched by directory, like Biome's `overrides` and `files.includes`, don't apply, so the result depends only on the text, the name and the configuration. Formatting it as its real destination would make it depend on the disk instead, since Biome applies its ignore settings to text only when a file exists at that path.

**Parameters**

| Parameter | Type                   | Default | Description                                                  |
| --------- | ---------------------- | ------- | ------------------------------------------------------------ |
| `content` | `string`               | —       | Required. The raw text content to format.                    |
| `options` | `TextFormatterOptions` | `{}`    | Optional. See [TextFormatterOptions](#textformatteroptions). |

**Returns** `Promise<string>` — the formatted text content. Rejects with a [`FormatFileError`](#formatfileerror) if the formatter fails, or a [`FormatterNotInstalledError`](#formatternotinstallederror) if the `formatter` named isn't installed.

<!-- twoslash
import { formatText } from 'format-file';
-->

```ts
const formatted = await formatText('export    const  foo={abc:1}', { ext: '.ts' });
```

#### TextFormatterOptions

Extends [FileFormatterOptions](#fileformatteroptions) with:

| Option           | Type                                                                                                                                               | Default         | Description                                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formatter`      | `'biome' \| 'prettier' \| 'inherit'`                                                                                                               | `'inherit'`     | Formatter to use.                                                                                                                                                                               |
| `unsafeFallback` | `boolean`                                                                                                                                          | `false`         | As for [files](#fileformatteroptions).                                                                                                                                                          |
| `cwd`            | `string`                                                                                                                                           | `process.cwd()` | As for [files](#fileformatteroptions).                                                                                                                                                          |
| `fileName`       | `string`                                                                                                                                           | —               | Name of the file the text is for, without its directory. Takes the place of `ext`. Some files are formatted by their whole name: Biome writes every array in a `package.json` on several lines. |
| `ext`            | `'.json'`, `'.jsonc'` or `` `.${'' \| 'c' \| 'm'}${'js' \| 'ts'}${'' \| 'x'}` `` (`.js`, `.ts`, `.mjs`, `.mts`, `.cjs`, `.cts`, `.jsx`, `.tsx`, …) | `'.js'`         | File extension used to select formatting rules.                                                                                                                                                 |

---

### `FormatFileError`

`import { FormatFileError } from 'format-file'`. The formatter failed on the input, such as on a syntax error or an invalid config.

| Property    | Type                    | Description                                            |
| ----------- | ----------------------- | ------------------------------------------------------ |
| `formatter` | `'biome' \| 'prettier'` | The formatter that failed.                             |
| `cause`     | `unknown`               | The formatter's own error, such as Biome's exit error. |

<!-- twoslash
import { FormatFileError, formatFile } from 'format-file';
-->

```ts
try {
    await formatFile('./src/generated.ts');
} catch (error) {
    if (error instanceof FormatFileError) {
        console.warn(`${error.formatter} could not format the file`, error.cause);
    } else {
        throw error;
    }
}
```

---

### `FormatterNotInstalledError`

`import { FormatterNotInstalledError } from 'format-file'`. The formatter named with the `formatter` option isn't installed where `format-file` is. Nothing was formatted. It is not a `FormatFileError`, so catching that to keep formatting best-effort still surfaces a missing formatter.

| Property      | Type                             | Description                    |
| ------------- | -------------------------------- | ------------------------------ |
| `formatter`   | `'biome' \| 'prettier'`          | The formatter that was named.  |
| `packageName` | `'@biomejs/biome' \| 'prettier'` | The package to install for it. |

## Migrating from 1.x

Version 1 tried the next formatter whenever one failed, and resolved even if all of them failed. Biome writes the files it can before it exits with an error, so one syntax error had Prettier reformat the whole batch in its own style. A file the project excluded with Biome's `files.includes` was formatted by Prettier instead.

Version 2 runs only the most preferred formatter, leaves ignored and unsupported files unchanged, and rejects with a `FormatFileError` when the formatter fails. To keep formatting best-effort, catch the error. Passing `unsafeFallback: true` restores the old behavior exactly, including leaving content unchanged when the `formatter` named isn't installed, but it is not recommended.
