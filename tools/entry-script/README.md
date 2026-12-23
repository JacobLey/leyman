<div style="text-align:center">

# entry-script

Node.js scripts whose main() only runs when they are the entry point, so tests can import them without side effects.

[![npm package](https://badge.fury.io/js/entry-script.svg)](https://www.npmjs.com/package/entry-script)
[![License](https://img.shields.io/npm/l/entry-script.svg)](https://github.com/JacobLey/leyman/blob/main/tools/entry-script/LICENSE)

</div>

Many Node.js scripts start doing their work the moment the file is loaded:

<!-- twoslash
// @filename: my-database.ts
export declare const database: {
    connect: () => Promise<void>;
};
// @filename: bin.ts
-->

```ts
// bin.ts
import { database } from './my-database.js';
await database.connect();
```

That makes the file hard to test, because importing it connects to the real database before a test has a chance to mock anything.

`entry-script` gives you a base class to extend and export as the module's `default`, with the script's work in a `main()` method. When Node is started with that file, `main()` runs with the command-line arguments. When a test (or any other module) imports it, nothing runs, so the test can construct the class with mocks and call `main()` itself.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/entry-script/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [EntryScript](#entryscript)
  - [Main](#main)
  - [ExpectedError](#expectederror)
  - [MainNotImplementedError](#mainnotimplementederror)
- [Also See](#also-see)

## Install

```sh
npm i entry-script
```

## Example

Export the class when you want tests to inject mocked dependencies via the constructor:

<!-- twoslash
/// <reference types="node" />
// @filename: my-database.ts
export declare const database: {
    connect: () => Promise<void>;
    disconnect: () => Promise<void>;
};
// @filename: my-middleware.ts
import type { RequestHandler } from 'express';
export declare const middleware: RequestHandler;
// @filename: my-app.ts
-->

```ts
// my-app.ts
import { EntryScript } from 'entry-script';
import express, { type Application } from 'express';
import { database } from './my-database.js';
import { middleware } from './my-middleware.js';

export class MyApp extends EntryScript {
    #app: Application;
    #database: typeof database;

    constructor(application = express(), db = database) {
        super();
        this.#app = application;
        this.#database = db;
    }

    // node ./my-app.js --port 8080
    public override async main([, port = '8080']: string[]): Promise<void> {
        await this.#database.connect();
        this.#app.use(middleware);
        this.#app.listen(Number.parseInt(port));

        await new Promise<void>(resolve => {
            process.once('SIGTERM', resolve);
        });

        await this.#database.disconnect();
    }
}

// Picked up when this file is the entry point
export default new MyApp();
```

Running `node ./my-app.js --port 8080` starts the server. Importing `MyApp` from a test gives you the class with no side effects.

Alternatively, export the class itself (not an instance) and implement the static form of `main`:

<!-- twoslash
import { EntryScript } from 'entry-script';
-->

```ts
export class MyApp extends EntryScript {
    public static override async main(argv: string[]): Promise<void> {
        // ...
    }
}

export default MyApp;
```

## Usage

`entry-script` is an ESM module, for Node.js 22.12 or later. It _must_ be `import`ed. To load from a CJS module, use dynamic import: `const { EntryScript } = await import('entry-script');`.

The `default` export of a module using `entry-script` must be either:

- An instance of an `EntryScript` subclass, in which case the instance `main(argv)` method is called.
- The `EntryScript` subclass itself, in which case the static `main(argv)` method is called.

**Without `export default`, the script does nothing.** `entry-script` only looks at the entry point's default export. A script that exports its class (or instance) by name, but not as the default, fails with a message saying so. A script that doesn't export it at all looks the same as a module that never used `entry-script` (JavaScript has no way to list a class's subclasses), so it exits with code 0 having run nothing.

Exactly one of the static or instance `main` must be implemented.

When Node starts, `entry-script` imports the script Node was started with (`process.argv[1]`) and calls `main` on its `default` export, once. The script can be named in any way Node accepts, so `node ./dist/cli` and `node ./dist` run `./dist/cli.js` and `./dist/index.js`. The check is on the entry point's default export, wherever it was defined, so a `bin.mjs` containing only `export { default } from './dist/cli.js';` runs the script it re-exports. Importing the module from anywhere else does nothing.

When `main` rejects with an [`ExpectedError`](#expectederror), its message and `cause` chain are printed, without a stack, and the process exits with code 1. Use it for failures the user caused, such as a bad flag, a missing file or a failed check. Any other error is a bug: it is an unhandled rejection, so Node prints it with its stack and exits with code 1. Either way the process ends there, even with a timer running or a connection open, once everything written to stdout and stderr is out.

When `main` waits for something that can no longer happen, such as an event of a socket that is already closed, Node runs out of work and exits. `entry-script` then prints that `main` never ended, and the process exits with code 13, as Node does for a top-level `await`. A script that means to end there calls `process.exit()`, or sets `process.exitCode`.

```ts
import { EntryScript, ExpectedError } from 'entry-script';

export default class Lint extends EntryScript {
    public static override async main([file]: string[]): Promise<void> {
        if (file === undefined) {
            // Prints `Pass a file to lint` and exits with code 1
            throw new ExpectedError('Pass a file to lint');
        }
        // ...
    }
}
```

## API

### `EntryScript`

Base class for entry point modules. Extend it, implement `main`, and export the class or an instance as `default`. The class is available as both the default export and a named export.

```ts
import EntryScript from 'entry-script';
```

```ts
import { EntryScript } from 'entry-script';
```

#### `.main(argv): Promise<void>`

Available as both a **static** and an **instance** method.

| Parameter | Type       | Default | Description                                                                                                    |
| --------- | ---------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `argv`    | `string[]` | —       | Required. Command-line arguments, equivalent to `process.argv` with the node executable and filename stripped. |

**Returns** `Promise<void>` — resolves when the script has finished executing.

The method to implement is determined by the export pattern:

- `export default new MyApp()` → implement the **instance** method.
- `export default MyApp` → implement the **static** method.

`main` is called implicitly by the `entry-script` lifecycle when the module is the entry point. During tests, call it directly on the class or instance to drive execution with controlled inputs.

`node ./my-app.js --port 8080` passes `argv = ['--port', '8080']`. In a packaged Electron app, where `process.argv` has no separate script path, only the binary is stripped.

**Throws** `MainNotImplementedError` (as a rejection, since `main` is `async`) — if the `main` that was called (static or instance) has not been overridden.

`EntryScript` is abstract, so `new EntryScript()` is a type error. Extend it instead.

### `Main`

Interface satisfied by any class with a `main(argv: string[]): Promise<void>` method. Used by `haywire-launcher` and other integrations that accept arbitrary entry implementations.

```ts
import type { Main } from 'entry-script';
```

### `ExpectedError`

Extends `Error`, with `name` `'ExpectedError'`. A failure the user caused, rather than a bug. When `main` rejects with one, `entry-script` prints its message, then a `Caused by: <name>: <message>` line for each error in its `cause` chain, without stacks, and exits with code 1. Wrap a library's error to print it this way, with a line saying what to do:

<!-- twoslash
// @filename: check-files.ts
export declare class CheckError extends Error {}
export declare const checkFiles: () => Promise<void>;
// @filename: index.ts
-->

```ts
import { ExpectedError } from 'entry-script';
import { checkFiles, CheckError } from './check-files.js';

try {
    await checkFiles();
} catch (error) {
    if (error instanceof CheckError) {
        throw new ExpectedError('Files are out of date. Run without --ci to update them', { cause: error });
    }
    throw error;
}
```

It is recognized by a `Symbol.for` brand rather than `instanceof`, so one thrown with another copy of `entry-script` (such as the one `haywire-launcher` depends on) is printed the same way.

```ts
import { ExpectedError } from 'entry-script';
```

### `MainNotImplementedError`

Extends `Error`, with `name` `'MainNotImplementedError'`. Rejected by the base class's `main` (instance or static) when a subclass did not override the one that was called. The message names the class, which `main` was called, and how to fix it:

```text
The static main() is not implemented on MyApp. Implement static main(argv), or, if it implements main(argv) on its instances, export an instance as the default: `export default new MyApp();`
```

```ts
import { MainNotImplementedError } from 'entry-script';
```

## Also See

- [`haywire-launcher`](https://www.npmjs.com/package/haywire-launcher) — combine dependency injection with entry-point handling using a haywire container
