# unknown-error

## 0.3.0

### Minor Changes

- 4a93d79: `formatError` prints an error's own `code` after its stack, as `code: "ECONNREFUSED"`, when it is a string or a number.
  
  `toError`, `getErrorMessage`, `walkErrors` and `formatError` take an `ErrorEvent`, which a browser passes to the `error` listeners of a window or worker, for the error it reports. It was rebuilt from its message, which lost the error's stack, name and cause.

### Patch Changes

- 0df48a1: `walkErrors` and `formatError` no longer throw a `RangeError` for an `AggregateError` with more than about 120,000 entries, or for a stack with that many lines. One walk now visits at most 100,000 entries of `errors` in all, so an `errors` getter that makes up new errors on each read can't keep it going until memory runs out. The error whose entries were left out has `truncated: true`, and `formatError` prints a `… more errors omitted` line under it.
  
  `formatError` prints one header for an error whose stack starts with another name. Node.js's own errors (`TypeError [ERR_INVALID_ARG_TYPE]: …`) keep theirs, and an error that got its `name` after its stack was captured is printed with that name.
  
  `toError` no longer throws when `Error.prototype` is frozen.

## 0.2.5

### Patch Changes

- 374867b: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.2.4

### Patch Changes

- 4de8746: - `getErrorMessage` returns `'[unreadable message]'` for an error-shaped object whose `message` getter throws, as for an Error, rather than `'[object Object]'`.
  - `formatError` no longer throws `RangeError: Invalid string length` on a cause chain thousands of levels deep with `maxDepth: Infinity`. Indentation stops growing at level 32.
  - A stack that `toError`, `walkErrors` or `formatError` creates starts at the call into `unknown-error`, where the runtime has `Error.captureStackTrace`.
  - Type `NonError`'s `name` as `'NonError'` rather than `string`.

## 0.2.3

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 0.2.2

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 0.2.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 0.2.0

### Minor Changes

- 8461cca: On Node.js 22, which has no `Error.isError`, Errors are recognized by `instanceof Error` or their `[object Error]` tag, as in older browsers.
- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 0.1.1

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 2939d32: Document in the README how `NonError` messages describe each kind of value, which properties `toError` copies, and the exported option and node types.

## 0.1.0

### Minor Changes

- 10e4fe6: Initial release: `toError`, `getErrorMessage`, `hasCode` and `NonError` to turn any caught value into a real Error without throwing, and `walkErrors` and `formatError` to walk and print `cause` chains and `AggregateError` entries.
