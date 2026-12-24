import type { Writable } from 'node:stream';
import { createHook } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { defaultImport } from 'default-import';
import { ExpectedError, formatExpectedError, isExpectedError } from '#expected-error';
import { MainNotImplementedError } from '#not-implemented-error';
import { args, bin } from '#process-argv';

export interface Main {
    /**
     * Method called at the "start" of execution, if default export is an instance.
     *
     * Must be extended with any custom logic if exporting an instance.
     *
     * @param argv - parameters to script, _after_ the node executable and file name.
     * `node ./foo-bar.js --bing bong` -> `['--bing', 'bong']`
     */
    main: (argv: string[]) => Promise<void>;
}

/**
 * Base class for all entry script executable files.
 * Extend this class and export the result as "default"
 * to run automatically, when that file is Node.js' entry point.
 */
export abstract class EntryScript implements Main {
    /**
     * Method called at the "start" of execution, if default export is an instance.
     *
     * Must be extended with any custom logic if exporting an instance.
     *
     * @param argv - parameters to script, _after_ the node executable and file name.
     * `node ./foo-bar.js --bing bong` -> `['--bing', 'bong']`
     * Based off process.argv
     * @throws {MainNotImplementedError} when not implemented
     */
    public async main(argv: string[]): Promise<void>;
    public async main(): Promise<void> {
        throw new MainNotImplementedError(true, { className: this.constructor.name });
    }

    /**
     * Method called at the "start" of execution, if default export is the class.
     *
     * Must be extended with any custom logic if exporting the class.
     *
     * @param argv - parameters to script, _after_ the node executable and file name.
     * `node ./foo-bar.js --bing bong` -> `['--bing', 'bong']`
     * Based off process.argv
     * @throws {MainNotImplementedError} when not implemented
     */
    public static async main(argv: string[]): Promise<void>;
    public static async main(): Promise<void> {
        throw new MainNotImplementedError(false, { className: this.name });
    }
}

const isEntryScript = (x: object): x is typeof EntryScript =>
    Object.prototype.isPrototypeOf.call(EntryScript, x);

const isRunnable = (x: unknown): x is EntryScript | typeof EntryScript =>
    x instanceof EntryScript || (typeof x === 'function' && isEntryScript(x));

const { resolve } = createRequire(import.meta.url);

/**
 * The exit code Node.js uses when it runs out of work while a top-level `await` is still waiting.
 */
const unsettledExitCode = 13;

/**
 * Types of asynchronous resources that don't keep a process alive: what runs before Node.js gets to the next event.
 */
const settledByItself: ReadonlySet<string> = new Set(['Microtask', 'PROMISE', 'TickObject']);

/**
 * Run a script, and fail the process if it ends while `main` is still waiting, for something that can no longer happen.
 * Node.js does the same for a top-level `await`, but doesn't see a promise that nothing awaits there.
 *
 * Only a process that runs out of work counts: a `main` that calls `process.exit()` has decided how it ends. A
 * `beforeExit` listener that calls it at once, without a code, hasn't: there was no work left by then.
 *
 * @param path - Node.js process entry point, for the message
 * @param script - script to run
 */
const runScript = async (path: string, script: Main): Promise<void> => {
    let isOutOfWork = false;
    // Another `beforeExit` listener may start more work, such as a timer or a request. Told as it starts, since its
    // callback may exit before any of ours would run.
    const newWork = createHook({
        init: (_id, type) => {
            if (!settledByItself.has(type)) {
                isOutOfWork = false;
            }
        },
    });
    const onBeforeExit = (): void => {
        isOutOfWork = true;
        newWork.enable();
    };
    const onExit = (): void => {
        if (!(isOutOfWork && process.exitCode === undefined)) {
            return;
        }

        process.stderr.write(
            `${path} ended before its main() did: main() is waiting for something that never happens\n`
        );
        process.exitCode = unsettledExitCode;
    };
    // Before any listener the script added as it was imported
    process.prependListener('beforeExit', onBeforeExit);
    process.on('exit', onExit);
    try {
        await script.main(args);
    } finally {
        newWork.disable();
        process.off('beforeExit', onBeforeExit);
        process.off('exit', onExit);
    }
};

/**
 * Method to load entry point module, and execute it if
 * it is a child class of EntryScript.
 *
 * The check happens locally (see call below) but is exported for testing purposes.
 * Should not be called elsewhere.
 *
 * @private
 * @param path - Node.js process entry point.
 * @rejects {ExpectedError} if the module has no default export, but exports an EntryScript by name
 */
export const runAsMain = async (path?: string): Promise<void> => {
    if (path === undefined) {
        return;
    }

    let rawEntryScript: object | null = null;
    try {
        // Node.js accepts a path without its extension, or a directory with an index file, which `import()` doesn't.
        // As a URL, since a path may contain characters that mean something else in one (e.g. `#`)
        rawEntryScript = (await import(pathToFileURL(resolve(path)).href)) as object;
    } catch {
        // Not importable, so not an entry script
    }
    const script = defaultImport(rawEntryScript);

    if (isRunnable(script)) {
        await runScript(path, script);
        return;
    }

    // Without a default export, an EntryScript exported by name can only be a forgotten `export default`, as
    // nothing would ever run it
    if (rawEntryScript === null || 'default' in rawEntryScript) {
        return;
    }
    const named = Object.entries(rawEntryScript).find(([, value]) => isRunnable(value));
    if (named) {
        throw new ExpectedError(
            `${path} has no default export, so its EntryScript "${named[0]}" did not run. ` +
                `Export it as the default: \`export default ${named[0]};\``
        );
    }
};

/**
 * Wait for what was written to a stream before, which is still in memory when it goes to a pipe that is slow to be read.
 *
 * @param stream - stream to wait for
 */
const flush = async (stream: Writable): Promise<void> =>
    new Promise(resolvePromise => {
        // Also called when the stream is closed, as when nothing reads the pipe anymore
        stream.write('', () => {
            resolvePromise();
        });
    });

/**
 * Handles a failure of `runAsMain`. An `ExpectedError` is printed without a stack, then the process exits with code 1.
 * Any other error is rethrown, so Node prints it as an unhandled rejection, with its stack, and exits with code 1.
 *
 * Both exit even while something is still open, such as a timer or a database connection that `main` didn't get to close.
 *
 * @param error - what `runAsMain` rejected with
 * @rejects {unknown} the error, unless it is an `ExpectedError`
 */
const handleFailure = async (error: unknown): Promise<void> => {
    if (!isExpectedError(error)) {
        throw error;
    }
    process.stderr.write(`${formatExpectedError(error)}\n`);
    await Promise.all([flush(process.stdout), flush(process.stderr)]);
    // eslint-disable-next-line unicorn/no-process-exit -- An exit code alone waits for what is open
    process.exit(1);
};

// Not awaited: the entry script imports this module, so awaiting its import here would deadlock
void runAsMain(bin).catch(handleFailure);
