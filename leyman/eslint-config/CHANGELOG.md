# @leyman/eslint-config

## 0.11.1

### Patch Changes

- db5d26c: `capitalized-comments` leaves c8's coverage hints as written (`/* c8 ignore next -- reason */`), as it does Biome's suppressions.

## 0.11.0

### Minor Changes

- 19b8e22: Update dependencies: `eslint-plugin-unicorn@81.0.2`, `typescript-eslint@8.76.0` (its `@typescript-eslint/*` packages), `eslint-plugin-import-x@4.20.3`, `eslint-plugin-jsdoc@65.8.6`. unicorn's new rules are on, except in tests for `unicorn/no-magic-escape-sequences` and `unicorn/no-two-element-array-literal-loop`.

## 0.10.0

### Minor Changes

- 57ed534: A disable comment that no longer suppresses anything is an error. It was a warning, which ESLint exits 0 on, so a stale one went unnoticed. `eslint --fix` removes them.

### Patch Changes

- 4a662fa: Six more problems are reported once: a `match` that should be `exec`, a regex that should be `startsWith` or `endsWith`, `delete` on an array element, `sort` without a comparator, a named import of `default`, and a `var` used outside its block. Each came from two or more rules saying the same.
- 4d0bf84: `ajv` is no longer a dependency. The `package.json` passed to the config is checked as strictly without it, and the error names every problem on one line: `Not a valid package.json file: name is missing, engines.node must be a string`.

## 0.9.0

### Minor Changes

- db7dba1: Where two rules reported the same problem, one of them is now off, so each problem is reported once. An `eslint-disable` comment naming a rule that is now off reports as unused: drop the rule's name from it, or the whole comment if no rule it still names reports there.
  
  Off, each for a rule that stays on: `require-unicode-regexp`, `no-control-regex`, `no-empty-character-class`, `no-regex-spaces`, `no-useless-backreference` and `prefer-named-capture-group` (regexp's rules), `no-duplicate-imports` (`import-x/no-duplicates`), `import-x/no-empty-named-blocks` (`unicorn/require-module-specifiers`), `no-else-return` (`unicorn/no-useless-else`), `no-undef-init` (`unicorn/no-useless-undefined`), unicorn's `logical-assignment-operators`, `no-negated-condition`, `no-useless-concat` and `operator-assignment` (the core rules of the same names), `n/no-process-exit` (`unicorn/no-process-exit`), `unicorn/prefer-node-protocol` (`n/prefer-node-protocol`), `unicorn/no-this-assignment` (`@typescript-eslint/no-this-alias`), and these sonarjs rules: `arguments-usage`, `code-eval`, `concise-regex`, `constructor-for-side-effects`, `duplicates-in-character-class`, `for-in`, `for-loop-increment-sign`, `generator-without-yield`, `no-alphabetical-sort`, `no-collapsible-if`, `no-control-regex`, `no-dead-store`, `no-duplicate-in-composite`, `no-empty-alternatives`, `no-empty-character-class`, `no-empty-group`, `no-fallthrough`, `no-identical-conditions`, `no-inconsistent-returns`, `no-invalid-regexp`, `no-labels`, `no-misleading-array-reverse`, `no-misleading-character-class`, `no-nested-conditional`, `no-primitive-wrappers`, `no-redundant-jump`, `no-reference-error`, `no-regex-spaces`, `no-require-or-define`, `no-unused-vars`, `no-useless-catch`, `prefer-default-last`, `prefer-promise-shorthand`, `prefer-single-boolean-return`, `single-char-in-character-classes`, `slow-regex`, `super-linear-regex` and `unused-import`. `unicorn/no-impossible-length-comparison` is off for TypeScript, where `sonarjs/no-collection-size-mischeck` reads the types and skips a `size` that isn't a collection's, and stays on for JavaScript, where the sonarjs rule is off.

### Patch Changes

- 4fb86d3: Turn `n/no-sync` off in JavaScript files. The rule asks for type information on every sync call inside a function, and JavaScript is linted without it, so ESLint failed on such a file with "You have used a rule which requires type information". TypeScript files keep the rule.
- 23cdd6e: One rule reports a use of something deprecated, where up to three did. `@typescript-eslint/no-deprecated` stays on for TypeScript. `sonarjs/deprecation` is off: it reported the same uses through TypeScript's internal API, and missed re-exports and object literal properties. `import-x/no-deprecated` is off for TypeScript and on for JavaScript, which the typed rule can't check. An import of a deprecated name is no longer reported on its own line in TypeScript, only where the name is used. Drop `sonarjs/deprecation` from `eslint-disable` comments, which now report as unused.

## 0.8.0

### Minor Changes

- ec05083: Update dependencies: @stylistic/eslint-plugin@6.1.0, eslint-plugin-unicorn@80.0.0
  
  New rules, on as errors: `unicorn/prefer-options-parameter`, `unicorn/prefer-regexp-exec` and `unicorn/require-spread-parentheses`. `unicorn/no-async-promise-finally` stays on, though unicorn 80 drops it from its presets.
- 9303fb4: Update dependencies: @typescript-eslint/eslint-plugin@8.75.0, @typescript-eslint/parser@8.75.0, @typescript-eslint/utils@8.75.0, eslint-config-prettier@10.2.0, eslint-plugin-import-x@4.19.0, eslint-plugin-jsdoc@65.7.5, eslint-plugin-n@18.6.0, eslint-plugin-perfectionist@5.14.0, eslint-plugin-regexp@3.3.3, globals@17.15.0
  
  New rules, on as errors: `import-x/no-self-package-import` outside `test/` (tests import the package by its own name, to test what its consumers get). `n/require-child-process-timeout` is off: a fixed timeout makes the result depend on how fast the machine is. `jsdoc/informative-docs` no longer checks `@default`, whose value may repeat the name it's the default of.

## 0.7.1

### Patch Changes

- ab41858: Turn off `sonarjs/no-implicit-dependencies`. In a pnpm workspace it counts `pnpm-workspace.yaml`'s `packages` globs as dependency names, so one negated glob lets every import through, and it reads a `#` subpath import as an empty package name. `import-x/no-extraneous-dependencies` already checks each import against the package's own `package.json`.
- 9696bf4: `unicorn/prefer-temporal` is off for a package whose `engines.node` floor is below Node.js 26, the first release with `Temporal` unflagged.
- 501f23e: README: say why pnpm reports an unmet `eslint` peer of eslint-plugin-react and eslint-plugin-jsx-a11y, and how to allow it.

## 0.7.0

### Minor Changes

- ff8fc26: - Update dependencies: @typescript-eslint/eslint-plugin@8.74.0, @typescript-eslint/parser@8.74.0, @typescript-eslint/utils@8.74.0. Turns on the new `@typescript-eslint/no-unsafe-class-instance-assignment`, which reports a value used where a class instance is expected but not built by its constructor (an object literal, or a cast).

### Patch Changes

- 685b427: - Update dependencies: eslint-plugin-sonarjs@4.2.3

## 0.6.1

### Patch Changes

- 4de8746: - The `typescript` peer is now `>=5.9.2 <6.1.0`, not `*`, which let TypeScript 7 install although typescript-eslint can't load it. Install `typescript@6`.
  - Lower the `eslint` peer range to `^10.4.0`, the oldest ESLint every included plugin supports.

## 0.6.0

### Minor Changes

- e20b03d: Tests are held to a new rule, `leyman/no-conditional-in-test`, which reports `if`, `switch`, conditional expressions and `catch` in a test's body (the callback passed to `it`, `test`, `specify` or `xit`, including mocha-chain and vitest-chain chains such as `withDb.test(...)`). A test that branches runs only one of its paths, without saying which. Functions defined inside a test, such as a fake implementation, aren't checked, and `try`/`finally` is allowed. Code that used to pass may now fail: split such tests, register a test per case, or assert errors with `.throw()` and `rejectedWith()`.

### Patch Changes

- a9bf2f2: `import-x/no-cycle` no longer follows imports into installed packages (`ignoreExternal`), which can't import a package's own files and so can't be part of a cycle. Following them parsed everything they import: linting a package that imports TypeScript took 15 s and 2.9 GB for 17 files, now 6 s and 760 MB. Workspace packages are still followed.
- d11321a: Comments that are leyman fork manifest region markers (`// fork-manifest:when ci`, `// fork-manifest:end`) no longer fail `capitalized-comments` or `unicorn/comment-content`, so a file can hold them without disabling either rule around them.

## 0.5.1

### Patch Changes

- 7b0c8d9: Update dependencies: @typescript-eslint/eslint-plugin@8.72.2, @typescript-eslint/parser@8.72.2, @typescript-eslint/utils@8.72.2. 8.72.2 fixes `prefer-string-starts-ends-with`'s autofix on `v`-flag regular expressions.

## 0.5.0

### Minor Changes

- e478481: `curly` (in its `all` style), `no-unexpected-multiline` and `unicorn/template-indent` are on. eslint-config-prettier, which the config applies last, turned them off along with the formatting rules, though a formatter doesn't fight them, so `unicorn/template-indent`'s `{ indent: 4 }` never applied.
- 6a8d4c4: Replace the deprecated rules still on with their maintained successors. `multiline-comment-style` and `spaced-comment` become `@stylistic/multiline-comment-style` and `@stylistic/spaced-comment` from `@stylistic/eslint-plugin`, with the same options. `@typescript-eslint/sort-type-constituents` becomes `perfectionist/sort-union-types` and `perfectionist/sort-intersection-types` from `eslint-plugin-perfectionist`, with the same order of kinds. Within a kind, members now sort naturally ignoring whitespace, so some unions need reordering: number literals come before string literals (`0 | ''`), a string before the longer strings it starts (`'date' | 'date-time'`), and a multi-line object or tuple type no longer sorts first for its line break. An intersection with a function or constructor type keeps its order, which can change the type, where the old rule sorted it too. Only these four rules of the two plugins are on.

### Patch Changes

- 4d43fed: `capitalized-comments` no longer reports Biome 2's suppression comments: `biome-ignore lint/<group>/<rule>: ...`, `biome-ignore-all`, `biome-ignore-start` and `biome-ignore-end`.
- d4bcc10: CommonJS files (`.cjs`, `.cts`) may use `require`, as the README says: `import-x/no-commonjs`, `sonarjs/no-require-or-define` and `n/prefer-process-get-builtin-module` no longer report it there.
- 564f4bf: JavaScript files are linted without type information, wherever they are: a `.js` file outside the package root and outside `tsconfig.json` no longer fails to parse. Where a type-aware typescript-eslint rule is off for JavaScript, the core rule it replaces now takes its setting rather than a bare `'error'`: `require-await` stays off, and `prefer-destructuring` keeps `array: false` for assignments. `@typescript-eslint/explicit-function-return-type`, `explicit-module-boundary-types` and `explicit-member-accessibility`, which JavaScript can't satisfy, are off for it.
- 91e6dea: eslint-plugin-n's rules (`n/no-unsupported-features/*`...) check against the same Node.js floor as the rest of the config. For a package without `engines`, that is the running Node.js and newer, where eslint-plugin-n fell back to Node.js 16 and reported APIs the package can use.
- 0cff1ac: `baseNamingConvention` drops a second public `typeProperty` entry allowing PascalCase, which never applied: the entry before it has the same selector and modifiers, and `@typescript-eslint/naming-convention` uses the first match. Type properties stay camelCase or snake_case, as they were.
- af9772a: The React, React Hooks and JSX accessibility rules are off for JavaScript files too, as for `.ts`: only `.tsx` files get them.

## 0.4.1

### Patch Changes

- 55962db: Require eslint-plugin-import-x `~4.18.0`, which accepts minimatch 11 (with its pattern amplification fix) where 4.17 needed minimatch 10. The four rules 4.18 added that contradict the config (`avoid-barrel-files`, `avoid-importing-barrel-files`, `avoid-namespace-import` and `avoid-re-export-all`) stay off.

## 0.4.0

### Minor Changes

- ca72e92: import-x now resolves imports with its own resolver, and follows TypeScript sources: `./file.js` finds `./file.ts`, as TypeScript's `nodenext` resolution does. It no longer loads the optional peer `eslint-import-resolver-node`, so `import-x/no-cycle` no longer crashes where that isn't installed (`autoInstallPeers: false`). Rules that resolve imports, such as `import-x/no-cycle` and `import-x/no-relative-parent-imports`, now check TypeScript imports they used to skip, so they may report errors that were there all along.

## 0.3.0

### Minor Changes

- 5b06d1c: `configGenerator` returns a promise, and only a package that depends on `react` loads and applies the React, React Hooks and JSX a11y plugins. A config that spreads the result needs `...(await configGenerator({ ... }))`. A package without React no longer loads about 2,200 modules on every lint, and `n/no-top-level-await` is off for `eslint.config.js`.

## 0.2.1

### Patch Changes

- ebb0dbb: Rewrite the README to introduce the package in plainer prose.

## 0.2.0

### Minor Changes

- ee0b74b: Update dependencies: @tanstack/react-query@5.105.0, eslint@10.14.0, globals@17.13.0, @typescript-eslint/eslint-plugin@8.72.1, @typescript-eslint/parser@8.72.1, @typescript-eslint/utils@8.72.1, eslint-plugin-regexp@3.3.2.
- 5e7e91f: Ships a skill for coding agents, `skills/eslint-config/SKILL.md`: the `configGenerator` options, what each directory is held to, when and how to disable a rule, and where to run ESLint from.

### Patch Changes

- a65f397: `unicorn/prefer-iterator-concat` stays off on a Node.js 26 floor: TypeScript's lib doesn't declare `Iterator.concat` yet, so the call it asks for doesn't type-check.

## 0.1.1

### Patch Changes

- 2148704: Leave off the rules eslint-plugin-import-x 4.18 adds that contradict the config: `avoid-namespace-import` (namespace imports are allowed), and `avoid-barrel-files`, `avoid-importing-barrel-files` and `avoid-re-export-all` (a package's entry point is a barrel of its API). Before this, 4.18 turned them on as errors.
  
  The plugins, `@eslint/js` and typescript-eslint now take `~` ranges, so a plugin's new rules only reach you with a release of this package.

## 0.1.0

### Minor Changes

- e3e0ba7: First public release: the ESLint flat config of the leyman monorepo, generated from each package's `package.json`. Supports Node.js 24.15 and newer. React's version is detected from the installed package when the package depends on React, rather than fixed.
