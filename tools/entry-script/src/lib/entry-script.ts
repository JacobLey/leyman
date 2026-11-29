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
        // As a URL, since a path may contain characters that mean something else in one (e.g. `#`)
        rawEntryScript = (await import(pathToFileURL(path).href)) as object;
    } catch {
        // Not importable, so not an entry script
    }
    const script = defaultImport(rawEntryScript);

    if (isRunnable(script)) {
        await script.main(args);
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
 * Handles a failure of `runAsMain`. An `ExpectedError` is printed without a stack, and the exit code set to 1.
 * Any other error is rethrown, so Node prints it as an unhandled rejection, with its stack, and exits with code 1.
 *
 * @param error - what `runAsMain` rejected with
 * @throws {unknown} the error, unless it is an `ExpectedError`
 */
const handleFailure = (error: unknown): void => {
    if (!isExpectedError(error)) {
        throw error;
    }
    process.stderr.write(`${formatExpectedError(error)}\n`);
    process.exitCode = 1;
};

// Not awaited: the entry script imports this module, so awaiting its import here would deadlock
void runAsMain(bin).catch(handleFailure);
