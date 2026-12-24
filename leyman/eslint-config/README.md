<div style="text-align:center">

# @leyman/eslint-config

An ESLint flat config for TypeScript ESM packages with nearly every rule on and a reason given for each exception, generated from each package's package.json.

[![npm package](https://badge.fury.io/js/@leyman%2Feslint-config.svg)](https://www.npmjs.com/package/@leyman/eslint-config)
[![License](https://img.shields.io/npm/l/@leyman/eslint-config.svg)](https://github.com/JacobLey/leyman/blob/main/leyman/eslint-config/LICENSE)

</div>

`@leyman/eslint-config` turns on every non-deprecated rule of ESLint and of ten plugins (typescript-eslint, import-x, jsdoc, n, regexp, sonarjs, unicorn, React, React Hooks and JSX accessibility) as an error, along with the successors of the deprecated rules it still wants: comment spacing from [ESLint Stylistic](https://eslint.style) and type union and intersection sorting from [Perfectionist](https://perfectionist.dev). The rules are read from the installed plugins, so a new rule is on as soon as this package takes the plugin release that adds it. Each rule that is turned off or configured has a comment saying why. Where two rules report the same problem, only one is on, so each problem is reported once. If only one of them reads the types, it is the one on for TypeScript, and the other is on for JavaScript, which is linted without types.

The config is generated from the package's `package.json`. Its workspace dependencies are treated as internal imports, rules that suggest APIs the package's oldest supported Node.js (`engines.node`) lacks are turned off, and the React rules depend on whether the package uses React. typescript-eslint's type-checked rules run through its project service, so there is no `parserOptions.project` to maintain.

All formatting rules are off, so Biome or Prettier can handle formatting. Three rules eslint-config-prettier also turns off stay on, since a formatter doesn't fight them: `curly` (in its `all` style), `no-unexpected-multiline` and `unicorn/template-indent`.

It is the config of the [leyman](https://github.com/JacobLey/leyman) monorepo, published as-is. Expect it to be strict and to change (see [Versioning](#versioning)).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
- [Versioning](#versioning)

## Install

```sh
npm i -D @leyman/eslint-config eslint typescript@6
```

`eslint` (`^10.4.0`) and `typescript` (`>=5.9.2 <6.1.0`) are peers. typescript-eslint supports TypeScript up to 6.0, and some of the sonarjs rules crash on TypeScript before 5.9. typescript-eslint doesn't load TypeScript 7's new compiler API by default, so a project that compiles with TypeScript 7 installs TypeScript 6 beside it for linting.

No release of `eslint-plugin-react` or `eslint-plugin-jsx-a11y` declares ESLint 10 as a peer yet, though both run on it (this package adapts eslint-plugin-react's rules), so pnpm reports an unmet `eslint` peer. To silence it, allow it in `pnpm-workspace.yaml`: `eslint-plugin-react>eslint: '10'` and `eslint-plugin-jsx-a11y>eslint: '10'` under `peerDependencyRules.allowedVersions`.

The package ships a skill for coding agents, `skills/eslint-config/SKILL.md`: the options, what each directory is held to, and when to disable a rule. pnpm (12.11 or later) links it into your agent's skills once you approve it: `pnpm approve`, or `'@leyman/eslint-config': { skills: true }` under `permissions` in `pnpm-workspace.yaml`.

## Example

`eslint.config.js` next to the package's `package.json` and `tsconfig.json`:

```js
import configGenerator from '@leyman/eslint-config';
import packageJson from './package.json' with { type: 'json' };

export default configGenerator({ configUrl: import.meta.url, packageJson });
```

Then run `eslint .` from the package directory.

## Usage

The package is ESM only, and runs on Node.js 24.15.0 or later (its `engines`), whatever the floor of the package it lints. The config returned is a flat config array, so you change it by appending your own entries, as with any flat config.

It expects this layout, per package:

| Path                                                   | What the config does with it                                                                                                                                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json`                                        | Found by typescript-eslint's project service from each TypeScript file, for type-aware rules. JavaScript files are linted without type information, so the type-aware rules are off for them, and each core rule one of them replaces takes its setting. |
| `src/`                                                 | Published code: importing a `devDependency` is an error here. `src/cli.ts` and `src/commands/**` may use `console`.                                                                                                                                      |
| `test/`                                                | Tests: Node.js globals, and rules that get in the way of tests (magic numbers, return types, `@ts-expect-error`...) are off.                                                                                                                             |
| `**/eslint/**`                                         | ESLint plugin code: visitors named after AST nodes and kebab-case rule names are allowed.                                                                                                                                                                |
| `coverage`, `dist`, `dist-test`, `out`, `node_modules` | Ignored.                                                                                                                                                                                                                                                 |

`.tsx` files get the React, React Hooks and JSX accessibility rules, and the other files (`.ts` and `.js`) don't. CommonJS files (`.cjs`, `.cts`) may use `require`.

Tests are also held to the config's own rule, `leyman/no-conditional-in-test`: a test's body has no `if`, `switch`, `?:` or `catch`, since a test that branches runs one of its paths without saying which. Functions defined inside a test, such as a fake, may branch.

A disable comment needs a description (`// eslint-disable-next-line rule -- why`), and one that no longer suppresses anything is an error.

### Importing the code under test

Tests import the package by its own name, as its users do: `import { slugify } from 'my-package'` resolves through the package's `exports` to its built files. Code that isn't exported is imported through a subpath import declared in `package.json`, pointing at the built files too:

```json
{
  "imports": { "#internal/*": "./dist/*" }
}
```

Then a test imports `#internal/lib/parse.js`. A relative import of the sources (`../src/index.ts`) fails `import-x/no-relative-parent-imports`, since it would load a second copy of the module and skip the published types.

### A command line interface

Only the file `bin` in `package.json` names has the shebang (`n/hashbang` reports one anywhere else), so it goes in a small `bin.mjs` at the package root, listed in `bin` and `files`, that loads the built CLI. Re-export its default export:

```js
#!/usr/bin/env node

export { default } from './dist/cli.js';
```

where `src/cli.ts` default-exports something that runs the CLI when the file is the process's entry point, such as a class extending [entry-script](https://www.npmjs.com/package/entry-script)'s `EntryScript`. Or import an exported function from it and call that. `export * from` fails `import-x/export` on a module without named exports, and a bare `import './dist/cli.js'` fails `import-x/no-unassigned-import` unless disabled with a reason. `src/cli.ts` and `src/commands/**` may use `console`.

### Published files

eslint-plugin-n holds published files to stricter rules (`n/no-top-level-await`, `n/no-unpublished-import`...), and decides which files are published from `files` in `package.json`, as npm does. Without `files`, every file counts as published, tests included, so list what the package publishes (`"files": ["dist", "bin.mjs"]`).

## API

### `configGenerator(params)`

The default export. Returns a promise of the flat config (`Linter.Config[]`) for one package, which ESLint takes as a config file's default export. A package that depends on React gets the React, React Hooks and JSX a11y plugins, loaded only then.

Await it to extend the config: `...(await configGenerator({ ... }))`.

| Parameter     | Type                       | Default | Description                                                                                                                                                                                                                                               |
| ------------- | -------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configUrl`   | `string`                   | —       | Required. `import.meta.url` of the package's `eslint.config.js`. typescript-eslint resolves `tsconfig.json` from its directory.                                                                                                                           |
| `packageJson` | `unknown`                  | —       | Required. The package's `package.json`, loaded. Must have a `name`; `engines.node`, if present, must start with `>=`.                                                                                                                                     |
| `node`        | `boolean`                  | `false` | Whether the package's code only runs on Node.js. By default only the globals Node.js shares with browsers (`fetch`, `URL`, `console`...) are defined, so code meant to run elsewhere can't use `process` or `Buffer` by accident. Tests always have them. |
| `plugins`     | `readonly ESLint.Plugin[]` | `[]`    | ESLint plugins shipped by your own packages, each turned on with its flat `configs.recommended` rules outside `test/`. Each needs `meta.namespace`.                                                                                                       |

**Rejects** with `Error` when `packageJson` isn't an object with a `name`, or `engines.node` doesn't name a floor; a `TypeError` when a plugin has no `meta.namespace` or no flat `configs.recommended`.

What it reads from `packageJson`:

| Field                                                | Effect                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, and dependencies with a `workspace:` version | Treated as internal imports by `import-x`.                                                                                                                                                                                                                                                                                  |
| `engines.node`                                       | Its major version is the package's floor. Rules that suggest a newer API (`unicorn/prefer-regexp-escape` before Node.js 24...) are off below the Node.js version that has it. Without `engines`, the running Node.js is the floor. eslint-plugin-n's rules (`n/no-unsupported-features/*`...) check against the same range. |
| `react` in any dependency field                      | React's version is detected from the installed package.                                                                                                                                                                                                                                                                     |

### `nonDeprecatedRules(name, plugin)`

Every non-deprecated rule of `plugin` that applies to JavaScript, as `'error'`, prefixed with `name/`. The config builds each plugin's rules with it, and you can use it to turn on another plugin the same way.

### `baseNamingConvention`, `reactComponentNamingConvention`

The options passed to `@typescript-eslint/naming-convention`, the second only in `.tsx` files. Spread them into your own entry to extend the convention rather than replace it.

### `@leyman/eslint-config/package-json-schema`

`packageJsonSchema` (the JSON Schema the `packageJson` parameter is checked against), `assertIsPackageJson` and the `PackageJson` type.

## Versioning

Before 1.0, a release that can make passing code fail (a new rule, a stricter option) is a minor, and other changes are patches.

Every rule a plugin ships is on, so the plugins (and `@eslint/js`, typescript-eslint, ESLint Stylistic and Perfectionist) are dependencies with `~` ranges: a plugin's patch releases reach you, but its minors, which add rules, only come with a release of this package, once each new rule is decided. Other dependencies take `^`.
