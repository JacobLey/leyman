<div style="text-align:center">

# unknown-error

Turn any caught `unknown` into a real Error without throwing, even for hostile values, other realms and deep or circular cause chains.

[![npm package](https://badge.fury.io/js/unknown-error.svg)](https://www.npmjs.com/package/unknown-error)
[![License](https://img.shields.io/npm/l/unknown-error.svg)](https://github.com/JacobLey/leyman/blob/main/tools/unknown-error/LICENSE)

</div>

In TypeScript's `strict` mode, a `catch` variable is `unknown`, because JavaScript can throw anything. Most codebases convert it with something like `value instanceof Error ? value : new Error(String(value))`, which works for an Error or a thrown string. But an Error from another realm (a `vm` context, an iframe or a worker) fails `instanceof Error` and loses its name and stack, and a plain error object from JSON becomes `Error: [object Object]`. If the value is a Proxy or has a throwing getter, the conversion itself throws, inside the `catch` that was meant to handle the error.

`unknown-error` turns any caught value into an Error without throwing, whatever the value is. Real Errors, including ones from other realms, are returned as they are, without being patched in place. Error-shaped objects (from JSON, RPC or `postMessage`) are rebuilt with their name, stack, cause and `code`. Anything else is wrapped in a `NonError` with a readable description, even for circular objects and BigInts.

It can also walk and print a whole error tree, following `cause` chains and `AggregateError` entries. The walk doesn't recurse, so circular or 100,000-deep chains end instead of overflowing the stack.

It runs in Node.js, Deno, Bun and browsers, and uses `Error.isError` where the runtime has it. It doesn't serialize errors for sending over JSON (use [serialize-error](https://www.npmjs.com/package/serialize-error) for that), but it can rebuild them on the other side.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/unknown-error/). For why it exists and the design decisions behind it, see [WHY-UNKNOWN-ERROR.md](https://github.com/JacobLey/leyman/blob/main/tools/unknown-error/WHY-UNKNOWN-ERROR.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [`toError(value)`](#toerrorvalue)
  - [`getErrorMessage(value)`](#geterrormessagevalue)
  - [`hasCode(value, code)`](#hascodevalue-code)
  - [`NonError`](#nonerror)
  - [`walkErrors(value, options?)`](#walkerrorsvalue-options)
  - [`formatError(value, options?)`](#formaterrorvalue-options)
- [Compared to alternatives](#compared-to-alternatives)

## Install

```sh
npm i unknown-error
```

## Example

<!-- twoslash
interface Config {
    readonly port: number;
}
declare const readConfig: () => Promise<Config>;
declare const defaultConfig: Config;
-->

```ts
import { formatError, getErrorMessage, hasCode, toError } from 'unknown-error';

export const loadConfig = async (): Promise<Config> => {
    try {
        return await readConfig();
    } catch (err) {
        if (hasCode(err, 'ENOENT')) {
            // `err` is `Error & { readonly code: 'ENOENT' }`
            return defaultConfig;
        }
        console.error(formatError(err));
        throw new Error(`Failed to read config: ${getErrorMessage(err)}`, { cause: toError(err) });
    }
};
```

## Usage

ESM only. Runs in Node.js 22.12 or later, Deno, Bun and browsers, with no Node.js APIs. From CommonJS, load it with a dynamic import: `const { toError } = await import('unknown-error');`

Errors are recognized with [`Error.isError`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error/isError) where the runtime has it: Node.js 24, Chrome 134, Firefox 138, Safari 18.4 and later. In Node.js 22 and older browsers, they are recognized by `instanceof Error` or their `[object Error]` tag instead, which works across realms too, but also lets through a Proxy around an Error and an object with a forged `Symbol.toStringTag`.

In Safari and in Node.js before 24.3, `Error.isError` returns `false` for a `DOMException`, so there a `DOMException` is rebuilt as a plain Error with the same name and message rather than returned as-is.

Every function takes `unknown`, so pass the `catch` variable straight in. None of them throw, whatever the value.

## API

### `toError(value)`

Converts any caught value to an Error.

| `value`                                              | Result                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| An Error, including one from another realm           | The same Error, unmodified                                                                                                        |
| An `ErrorEvent`, as a window's `error` listener gets | The Error it was dispatched for, or its `error` converted by the rows below. Without an `error`, it is rebuilt from its `message` |
| An object with a string `message`                    | A new `Error` with the object's `message`, `name`, `stack` and `cause`, and its other own properties (like `code`) copied over    |
| Anything else                                        | A new [`NonError`](#nonerror) describing it                                                                                       |

**Returns** `Error`.

<!-- twoslash
import { toError } from 'unknown-error';
-->

```ts
toError(new TypeError('x'));                         // the same TypeError
toError({ name: 'HttpError', message: 'Not found', status: 404 });
// HttpError: Not found, with `status: 404`
toError('boom');                                     // NonError: boom
toError({ count: 1n });                              // NonError: {"count":"1n"}
```

An error-like object's `cause` is kept as it is, not converted, so a cause that came through JSON stays a plain object. [`walkErrors`](#walkerrorsvalue-options) and [`formatError`](#formaterrorvalue-options) convert each cause as they reach it. Properties the new Error already has, own or inherited, are not copied, so a JSON-parsed `"__proto__"` key can't replace its prototype.

An error-like object without a `stack`, and a `NonError`, get a stack starting at the `toError` call (or the `walkErrors` or `formatError` call that converted it), since the original location is unknown. Where the runtime has no `Error.captureStackTrace` (every current engine has it), the stack starts in `unknown-error`'s own frames instead.

A [`NonError`](#nonerror) message describes the value as follows:

| Value                                        | Message                                                                 |
| -------------------------------------------- | ----------------------------------------------------------------------- |
| String                                       | The string itself                                                       |
| `null`, `undefined`, number, boolean, symbol | `String(value)`, like `'null'` or `'Symbol(id)'`                        |
| BigInt                                       | `'10n'`                                                                 |
| Function                                     | `'[Function name]'`, never its source                                   |
| Object or array                              | JSON, with circular references as `"[Circular]"` and BigInts as `"10n"` |

When an object's JSON is empty (`toJSON` returns `undefined`) or throws, the message falls back to `String(value)`, then to the object's tag (`[object Object]`), and finally to `[unprintable value]`.

### `getErrorMessage(value)`

The message of `toError(value)`.

**Returns** `string`. A `message` that isn't a string is stringified, and one whose getter throws gives `'[unreadable message]'`, on an Error or an error-shaped object alike.

<!-- twoslash
import { getErrorMessage } from 'unknown-error';
-->

```ts
getErrorMessage(new Error('boom')); // 'boom'
getErrorMessage(404);               // '404'
```

### `hasCode(value, code)`

Whether `value` is an Error whose `code` property equals `code`. A type guard, so it narrows `value` to `Error & { readonly code: typeof code }`.

| Parameter | Type               | Default | Description                         |
| --------- | ------------------ | ------- | ----------------------------------- |
| `value`   | `unknown`          | —       | A caught value.                     |
| `code`    | `string \| number` | —       | The code to match, like `'ENOENT'`. |

**Returns** `boolean`.

Only real Errors match. To match error-like objects too, convert them first: `hasCode(toError(err), 'E_TIMEOUT')`.

### `NonError`

`class NonError extends Error`. Wraps a thrown value that was neither an Error nor shaped like one.

#### `new NonError(thrown, options?)`

| Parameter | Type           | Default | Description                              |
| --------- | -------------- | ------- | ---------------------------------------- |
| `thrown`  | `unknown`      | —       | The value that was thrown.               |
| `options` | `ErrorOptions` | —       | Standard Error options, such as `cause`. |

#### Properties

| Property  | Type         | Description                                                                                                                                                        |
| --------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`    | `'NonError'` |                                                                                                                                                                    |
| `message` | `string`     | A description of `thrown`: strings as-is, objects as JSON (with circular references and BigInts handled), functions as `[Function name]`. Cut to 1,000 characters. |
| `thrown`  | `unknown`    | The original value.                                                                                                                                                |

### `walkErrors(value, options?)`

Visits `value`, its `cause` chain and the `errors` of any `AggregateError`, depth first: an error, then its cause, then its `errors` in order.

Every value is converted with `toError`, so a cause that isn't an Error still appears. A value already visited is skipped, so circular chains end. Primitives have no identity, so the same string can be visited more than once. One walk visits at most 100,000 entries of `errors` in all, so that an `errors` getter that makes up new errors on each read can't keep it going.

| Parameter          | Type      | Default | Description                                                                  |
| ------------------ | --------- | ------- | ---------------------------------------------------------------------------- |
| `value`            | `unknown` | —       | A caught value.                                                              |
| `options.maxDepth` | `number`  | `32`    | Deepest level to visit. The root is level `0`. Pass `Infinity` for no limit. |

**Returns** `Generator<ErrorNode, void, undefined>`. The option and node types are exported as `WalkOptions`, `ErrorNode` and `ErrorRelation`.

#### `ErrorNode`

| Property    | Type                               | Description                                                                                                                                                                                  |
| ----------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `error`     | `Error`                            | The value, converted with `toError`.                                                                                                                                                         |
| `depth`     | `number`                           | Distance from the root, which is `0`.                                                                                                                                                        |
| `relation`  | `'root' \| 'cause' \| 'aggregate'` | How it relates to its parent: the value passed in, its parent's `cause`, or an entry in its parent's `errors`.                                                                               |
| `truncated` | `boolean`                          | `true` when `maxDepth` stopped the walk here, so this error's own cause and errors were skipped, or when the walk had visited 100,000 entries of `errors`, so the rest of this error's were. |

<!-- twoslash
import { walkErrors } from 'unknown-error';
-->

```ts
const error = new AggregateError([new Error('a'), 'b'], 'all', { cause: new Error('why') });

for (const { error: node, depth, relation } of walkErrors(error)) {
    console.log(depth, relation, node.message);
}
// 0 root all
// 1 cause why
// 1 aggregate a
// 1 aggregate b
```

### `formatError(value, options?)`

Formats an error with every cause and `AggregateError` entry, each indented under its parent. Takes the same options as [`walkErrors`](#walkerrorsvalue-options).

**Returns** `string`.

<!-- twoslash
import { formatError } from 'unknown-error';
-->

```ts
const refused = Object.assign(new Error('connect 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
console.log(formatError(new Error('request failed', { cause: refused })));
// Error: request failed
//     at ...
//     Caused by: Error: connect 127.0.0.1:5432
//         at ...
//         code: "ECONNREFUSED"
```

Causes are labeled `Caused by:`, and `AggregateError` entries `-`. Each error is printed as its `stack`, with a `Name: message` line added first when the stack doesn't start with one (as in Firefox and Safari). A stack captured before the error got its name, as V8 may do for a class that sets `name` in its constructor, is printed with the error's name. A string or number `code` that the error has itself, such as those Node.js sets, follows its stack. Where the walk was cut short, a `… more causes omitted` or `… more errors omitted` line says so.

Indentation stops growing at level 32 (the default `maxDepth`): deeper levels are indented the same as level 32, so with `maxDepth: Infinity` the output grows in proportion to the depth rather than its square.

## Compared to alternatives

|                                     | unknown-error | [normalize-exception](https://www.npmjs.com/package/normalize-exception) | [ensure-error](https://www.npmjs.com/package/ensure-error) | [serialize-error](https://www.npmjs.com/package/serialize-error) | [pony-cause](https://www.npmjs.com/package/pony-cause) |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------ |
| Never throws on hostile values      | ✅            | ✅                                                                       | ❌                                                         | ❌                                                               | —                                                      |
| Errors from other realms            | ✅            | ✅                                                                       | ❌                                                         | ✅                                                               | ❌                                                     |
| Readable circular and BigInt values | ✅            | ❌                                                                       | ❌                                                         | ❌                                                               | —                                                      |
| Leaves your errors unmodified       | ✅            | ❌                                                                       | ❌                                                         | ✅                                                               | —                                                      |
| Causes and `AggregateError`         | ✅            | ✅                                                                       | ✅                                                         | —                                                                | Causes only                                            |
| 10,000-deep cause chains            | ✅            | ❌                                                                       | ❌                                                         | —                                                                | ❌                                                     |

Each cell is checked by a [comparison test suite](https://github.com/JacobLey/leyman/blob/main/e2e/unknown-error-comparison/test/integration/comparison.spec.ts). For every case, and where hand-written conversions fall short, see [WHY-UNKNOWN-ERROR.md](https://github.com/JacobLey/leyman/blob/main/tools/unknown-error/WHY-UNKNOWN-ERROR.md#comparison).
