---
name: cli
description: Structure of a package's command line interface (yargs commands collected by a haywire list, launched with haywire-launcher)
---

# CLIs

A package with a `bin` builds its CLI in one of two shapes, by how much there is to compose:

- **One command:** `bin.mjs` and one `src/cli.ts`, building yargs directly. [`apps/barrelify`](../../../apps/barrelify/) is the reference.
- **A list of commands:** from the second command on, or when a command's dependencies meet the [DI bar](../coding-patterns/SKILL.md#dependency-injection-when-to-use-it-when-not-to). [`apps/nx-lifecycle`](../../../apps/nx-lifecycle/) is the reference.

The exception is [`apps/trusted-tsc`](../../../apps/trusted-tsc/): a `tsc` pass-through with no commands of its own, which forwards raw arguments, so a parser could only get in the way, and which promises to have no dependencies.

## One command

| File | Contents |
|------|----------|
| `bin.mjs` | `#!/usr/bin/env node`, re-exporting `default` from `./dist/cli.js`. Listed in `package.json` `bin` and `files` |
| `src/cli.ts` | `export default class Cli extends EntryScript`, from `entry-script`, with a static `main(argv)` that builds and runs yargs. It only runs when the script is the entry point |

The logic the command calls lives in `src/lib/`, as the package's API does. `test/integration/cli.spec.ts` runs `./bin.mjs` as a subprocess.

## Failures

Both shapes run through `entry-script`, which tells a user's failure from a bug by its class, never its message. A failure the user caused (a bad flag value, a missing input, an invalid config or schema, an edited output, a failed check) is thrown as entry-script's `ExpectedError`: it prints its message, then a `Caused by: <name>: <message>` line for each `cause`, without a stack, and exits with code 1. Anything else is a bug, so let it propagate: Node prints it with its stack.

The handler decides which errors are expected. Validate options by throwing `ExpectedError` directly, and wrap the errors of the libraries it calls by their classes, with a message saying what to do:

```ts
try {
    await populateFiles(files, { check: !options.write });
} catch (error) {
    if (error instanceof PopulateFilesCheckError) {
        throw new ExpectedError('Files are out of date. Run the same command with --write to update them', { cause: error });
    }
    throw error;
}
```

When a library reports a user's mistake as a plain `TypeError`, validate that input in the handler first (calling the library's own check), rather than treating every `TypeError` as expected. [`apps/genever`](../../../apps/genever/ts/src/cli.ts) wraps populate-files', genever's, parse and file system errors this way. `test/integration/cli.spec.ts` asserts the whole `stderr` and the exit code of each expected failure, so a stack can't creep back in.

## A list of commands

The CLI never lists its commands. Each command adds itself to a [haywire list](../../../tools/haywire/README.md#lists), and the CLI receives the whole list. Adding a command touches the command's file and the container, never `cli.ts`.

### Files

| File | Contents |
|------|----------|
| `bin.mjs` | `#!/usr/bin/env node`, re-exporting `default` from `./dist/bin.js`. Listed in `package.json` `bin` and `files` |
| `src/bin.ts` | `export default launch(cliContainer, MyCli)`, from `haywire-launcher`. The container is only resolved once the script runs as the entry point |
| `src/cli.ts` | The `MyCli` class (`implements Main`) and its binding |
| `src/container.ts` | `cliModule`, adding the CLI and every command binding, and `cliContainer` |
| `src/commands/lib/types.ts` | The input shared by every command, the `Command` type, `RegisterCommand` and `commandId` |
| `src/commands/<name>-command.ts` | One command and its binding |

### Commands

A command is a plain yargs command module, typed as `Command<ExtendedInput>`, where `ExtendedInput` extends the shared input with the command's own options.

Commands can't be collected directly, as each handler takes a different input. The list holds a function that registers the command on the CLI, so every command stays type-checked against its own input:

```ts
// src/commands/lib/types.ts
export type RegisterCommand = (cli: Argv<MyCommandInput>) => Argv<MyCommandInput>;
export const commandId = identifier<RegisterCommand>().list();

// src/commands/foo-command.ts
export const fooCommand: Command<FooCommandExtendedInput> = { command: 'foo', /* ... */ };
export const fooCommandBinding = bind(commandId).withInstance(cli => cli.command(fooCommand));
```

The CLI class sets the options shared by every command, then applies each command in turn:

```ts
// src/cli.ts
export class MyCli implements Main {
    readonly #commands: readonly RegisterCommand[];

    public constructor(commands: readonly RegisterCommand[]) {
        this.#commands = commands;
    }

    public async main(argv: string[]): Promise<void> {
        let cli: Argv<MyCommandInput> = yargs().scriptName('my-cli') /* shared options, .strict().help()... */;
        for (const register of this.#commands) {
            cli = register(cli);
        }
        await cli.parseAsync(argv, {}, MyCli.#yargsOutput);
    }
}

export const myCliBinding = bind(MyCli).withDependencies([commandId]).withConstructorProvider();
```

haywire does not guarantee the order of list elements from separate bindings, so don't depend on command order (it only affects the order of `--help`).

Don't validate options with `.check()`: while [yargs#1975](https://github.com/yargs/yargs/issues/1975) is open, a failing check still runs the handler whenever `parseAsync` is given a callback, as above. Validate in the handler instead, and throw an [`ExpectedError`](#failures). Validation yargs does itself (`demandOption`, `choices`, `.strict()`) is unaffected.

<!-- @drop-when released https://github.com/yargs/yargs/issues/1975 tagged v* -->

Commands themselves only take dependencies from haywire when they meet the [DI bar](../coding-patterns/SKILL.md#dependency-injection-when-to-use-it-when-not-to). Otherwise they import directly.

### Tests

- `test/unit/container.spec.ts` runs `cliContainer.check()`, which catches wiring a type check can't.
- `test/integration/cli.spec.ts` runs `./bin.mjs` as a subprocess. With more than one command, assert that `--help` lists every command, so a command missing from the container fails.
