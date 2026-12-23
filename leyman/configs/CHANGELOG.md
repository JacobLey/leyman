# @leyman/configs

## 0.5.0

### Minor Changes

- b148b95: `mocharc.js`, a Mocha config that fails the runs Mocha passes without testing anything: one with no tests, one narrowed by `.only` (pass `--grep` instead), one where a promise rejects with nothing handling it, and one whose process ends before Mocha does. Pass it with `mocha --config node_modules/@leyman/configs/mocharc.js`.

## 0.4.1

### Patch Changes

- 166b318: README: say that every config needs `@types/node`, how tests are compiled for the Vitest config, and that the package ships the principles skill.

## 0.4.0

### Minor Changes

- 4de8746: - `c8rc.json` sets `"check-coverage": true`, so c8 exits with 1 below its 100% thresholds without passing `--check-coverage`.

## 0.3.0

### Minor Changes

- 97cf632: `tsconfig.test.json` sets `rootDir` to the test folder and `outDir` to the `dist-test/` folder beside it, so a subpath import of compiled tests (`"#test/*": "./dist-test/*"`) type-checks against the test sources. Tests still emit nothing.

## 0.2.1

### Patch Changes

- ebb0dbb: Rewrite the README to introduce the package in plainer prose.

## 0.2.0

### Minor Changes

- d20634b: Ships the framework's principles as a skill, `skills/principles/SKILL.md`, so a coding agent reads the principles of the version installed. pnpm links it into an agent's skills once approved, which `@leyman/nx-plugin`'s `init` does.

## 0.1.0

### Minor Changes

- 13eae67: First public release: tsconfig bases for Node.js 22 and 24 support floors and for tests, plus SWC, c8, Biome and Vitest configs.
