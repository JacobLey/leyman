---
description: Install entry-script, write a script's main(), run it, and test it without running it on import.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i entry-script
```

```sh [pnpm]
pnpm add entry-script
```

```sh [yarn]
yarn add entry-script
```

:::

::: tip
entry-script requires Node.js 22.12 or later, and is ESM only.
:::

## Write a script

Extend `EntryScript`, implement `main`, and export an instance as the module's `default`. Take dependencies through the constructor, with the real ones as defaults:

```ts
interface Database {
    connect(): Promise<void>;
    count(): Promise<number>;
}
declare const database: Database;
// ---cut---
// count-users.ts
import { EntryScript } from 'entry-script';

export class CountUsers extends EntryScript {
    readonly #db: Database;

    public constructor(db: Database = database) {
        super();
        this.#db = db;
    }

    public override async main([format = 'text']: string[]): Promise<void> {
        await this.#db.connect();
        const count = await this.#db.count();
        console.log(format === 'json' ? JSON.stringify({ count }) : `${count} users`);
    }
}

export default new CountUsers();
```

Run it with `node count-users.js json`, and `main` receives `['json']`, the arguments after the script path.

## When `main` runs

When Node starts, entry-script imports the script Node was started with (`process.argv[1]`), and calls `main` on its default export, if that's an `EntryScript` instance or subclass. Importing the module from anywhere else does nothing.

- The script can be named in any way Node accepts: `node ./dist/cli` runs `./dist/cli.js`, and `node ./dist` runs `./dist/index.js`.
- The check is on the entry point's default export, wherever it was defined. A `bin.mjs` that only does `export { default } from './dist/cli.js';` runs the script it re-exports.
- The script must be the module's `default` export. One exported only by name fails with a message saying so, but one not exported at all runs nothing, and the process exits with code 0.
- Exactly one of `main` and `static main` must be implemented. Calling the other throws `MainNotImplementedError`.

## Failing

Throw an `ExpectedError` for a failure the user caused, such as a bad argument or a missing file. entry-script prints its message (and its `cause` chain), without a stack, and exits with code 1:

```ts
import { EntryScript, ExpectedError } from 'entry-script';

export default class Greet extends EntryScript {
    public static override async main([name]: string[]): Promise<void> {
        if (name === undefined) {
            // Prints `Pass a name to greet` and exits with code 1
            throw new ExpectedError('Pass a name to greet');
        }
        console.log(`Hello, ${name}!`);
    }
}
```

Any other error is treated as a bug: it is an unhandled rejection, so Node prints it with its stack and exits with code 1.

Either way the process ends there, even with a timer running or a connection open, once everything written to stdout and stderr is out.

When `main` waits for something that can no longer happen, such as an event of a socket that is already closed, Node runs out of work and exits. entry-script then prints that `main` never ended, and the process exits with code 13, as Node does for a top-level `await`. A script that means to end there calls `process.exit()`, or sets `process.exitCode`.

## Test it

Import the class, pass test doubles to the constructor, and call `main` with the arguments to test. Nothing ran when the module was imported:

```ts
interface Database {
    connect(): Promise<void>;
    count(): Promise<number>;
}
declare class CountUsers {
    constructor(db?: Database);
    main(argv: string[]): Promise<void>;
}
// ---cut---
const fakeDb: Database = { connect: async () => {}, count: async () => 3 };

// Prints {"count":3}
await new CountUsers(fakeDb).main(['json']);
```

## Exporting the class

A script that needs no instance can export the class, and implement `static main`:

```ts
import { EntryScript } from 'entry-script';

export default class Version extends EntryScript {
    public static override async main(): Promise<void> {
        console.log('1.0.0');
    }
}
```

## Next steps

- [haywire-launcher](/packages/haywire-launcher/): build the script from a dependency injection container, only when it runs.
- [API reference](/packages/entry-script/reference/api).
