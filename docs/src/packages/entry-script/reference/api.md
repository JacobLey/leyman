---
description: The EntryScript class, the Main interface, ExpectedError and MainNotImplementedError.
---

# API

entry-script is ESM only. From CommonJS, load it with a dynamic import: `const { EntryScript } = await import('entry-script');`.

## `EntryScript`

Abstract base class of an entry script. Also the default export.

```ts
import EntryScript from 'entry-script';
// or
import { EntryScript as Named } from 'entry-script';
```

| Method                                       | Description                                                       |
| -------------------------------------------- | ----------------------------------------------------------------- |
| `main(argv: string[]): Promise<void>`        | Runs the script, when the module's default export is an instance. |
| `static main(argv: string[]): Promise<void>` | Runs the script, when the module's default export is the class.   |

Implement one of them. The other throws `MainNotImplementedError`.

`argv` is the command-line arguments after the script path: `node script.js --port 8080` passes `['--port', '8080']`. In a packaged Electron app, where `process.argv` has no separate script path, only the binary is stripped.

`main` is called once, when Node was started with the module (or with a module that re-exports it as its `default`). If it rejects with an [`ExpectedError`](#expectederror), its message is printed without a stack, and the process exits with code 1. Any other error is an unhandled rejection, so Node prints it with its stack and exits with code 1. If it never settles, and Node runs out of work, a message says so and the exit code is 13, unless the script called `process.exit()` or set `process.exitCode`.

When the entry point has no default export, but exports an `EntryScript` subclass or instance by name, nothing would run it, so entry-script fails with a message saying to export it as the default. A script that isn't exported at all can't be detected, and runs nothing.

## `Main`

```ts
import type { Main } from 'entry-script';
```

Anything with a `main(argv: string[]): Promise<void>` method. [haywire-launcher](/packages/haywire-launcher/) accepts any `Main` from a container, not only `EntryScript` subclasses.

## `ExpectedError`

```ts
import { ExpectedError } from 'entry-script';
```

Extends `Error`. A failure the user caused, such as a bad flag, a missing file or a failed check, rather than a bug. When `main` rejects with one, entry-script prints its message, then a `Caused by: <name>: <message>` line for each error in its `cause` chain, without stacks, and exits with code 1. To print a library's error this way, wrap it, with a message saying what to do:

```ts
import { ExpectedError } from 'entry-script';

declare const checkFiles: () => Promise<void>;
declare class CheckError extends Error {}
// ---cut---
try {
    await checkFiles();
} catch (error) {
    if (error instanceof CheckError) {
        throw new ExpectedError('Files are out of date. Run without --ci to update them', {
            cause: error,
        });
    }
    throw error;
}
```

It is recognized by a `Symbol.for` brand rather than `instanceof`, so one created by another copy of entry-script (such as [haywire-launcher](/packages/haywire-launcher/)'s) is printed the same way.

## `MainNotImplementedError`

Thrown by the `main` (or `static main`) that a subclass didn't implement. Its message names the class, says which `main` was called, and how to fix it.
