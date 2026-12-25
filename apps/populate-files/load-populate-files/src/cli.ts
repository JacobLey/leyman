import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { parseCwd } from 'parse-cwd';
import { PopulateFilesCheckError, PopulateFilesOwnershipError } from 'populate-files';
import { LoadPopulateFilesError } from './lib/errors.js';
import { loadAndPopulateFiles } from './lib/load-populate-files.js';

const yargsOutput = (e: Error | undefined, _argv: unknown, log: string): void => {
    if (e) {
        process.exitCode = 1;
        if (log) {
            console.error(log);
        }
    } else if (log) {
        console.log(log);
    }
};

/**
 * Wraps an error the user caused (in the config module or a file it generates) in an `ExpectedError` saying
 * what to do, so it prints without a stack. Anything else is a bug, or an error the config module threw while
 * loading, whose stack points into the module, and is returned as is.
 *
 * @param error - what `loadAndPopulateFiles` threw
 * @returns the error to throw
 */
const toCliError = (error: unknown): unknown => {
    if (error instanceof LoadPopulateFilesError) {
        return new ExpectedError('Could not read the files to populate', { cause: error });
    }
    if (error instanceof PopulateFilesCheckError) {
        const files = error.files.map(({ filePath, reason, difference }) => {
            const suffix = difference === undefined ? '' : ` (${difference})`;
            return `- ${filePath}: ${reason}${suffix}`;
        });
        // The error itself is left out, as it says what to pass to the function
        return new ExpectedError(
            [
                'Files are out of date:',
                ...files,
                'To update them, run the same command with --write',
            ].join('\n')
        );
    }
    if (error instanceof PopulateFilesOwnershipError) {
        return new ExpectedError(
            error.reason === 'conflicted-section'
                ? 'A merge conflict in manual sections has to be resolved by hand, so the file was left as it is. Resolve it there, then run the same command again'
                : 'A file may hold edits, so it was left as it is. Pass --force to overwrite or remove it',
            { cause: error }
        );
    }
    return error;
};

/**
 * LoadPopulateFiles CLI. Run `./bin.mjs --help` for options.
 */
export default class Cli extends EntryScript {
    /**
     * Entry point to CLI script.
     *
     * @param argv - process arguments
     */
    public static override async main(argv: string[]): Promise<void> {
        // eslint-disable-next-line import-x/no-relative-parent-imports -- The build is one level below package.json
        const packageJson = await import('../package.json', { with: { type: 'json' } });

        await yargs()
            .scriptName('load-populate-files')
            .option({
                cwd: {
                    type: 'string',
                    default: '.',
                    describe: 'Relative working directory for all paths',
                },
                targetDir: {
                    type: 'string',
                    default: '.',
                    describe:
                        'Target directory for resolving output file paths. Defaults to resolved cwd.',
                    alias: 't',
                },
            })
            .strict()
            .help()
            .alias('help', 'info')
            .version(packageJson.default.version)
            .command(
                ['$0', 'load-populate-files'],
                'Read pre-generated content and write to file',
                command =>
                    command
                        .options({
                            filePath: {
                                describe: 'File that exports data content to populate',
                                type: 'string',
                                required: true,
                            },
                            write: {
                                describe:
                                    'Write the files. Without it, nothing is written, and any file that is not up to date fails',
                                type: 'boolean',
                            },
                            check: {
                                describe:
                                    'Fail if any file is not up to date, as without --write. --no-check is the same as --write',
                                type: 'boolean',
                                alias: 'ci',
                            },
                            unsafeCheckInCi: {
                                describe:
                                    'Check in CI, and write anywhere else, so what the command does depends on where it runs',
                                type: 'boolean',
                            },
                            dryRun: {
                                describe:
                                    'Print the files that would change, without writing them or failing, unless --check is given',
                                type: 'boolean',
                                default: false,
                            },
                            clean: {
                                describe:
                                    'Remove files the --manifest listed that are no longer generated, which it requires. Without --write, fail instead of removing.',
                                type: 'boolean',
                                default: false,
                            },
                            unsafeCleanUnlisted: {
                                describe:
                                    'With --clean and no --manifest, remove every file in --target-dir that is not generated, hand-written or not',
                                type: 'boolean',
                                default: false,
                            },
                            force: {
                                describe:
                                    'Overwrite (or with --clean, remove) signed files and files tracked by --manifest even if they were edited, are not signed or not listed, or are malformed, dropping orphaned and conflicted manual sections',
                                type: 'boolean',
                                default: false,
                            },
                            manifest: {
                                describe:
                                    'Record generated files in this manifest (relative to --cwd), to detect edits to them and only --clean files it lists',
                                type: 'string',
                            },
                        })
                        // Neither has a default, so a flag that is given as false still conflicts
                        .conflicts('write', 'check')
                        .conflicts('unsafeCheckInCi', ['write', 'check'])
                        .strict(),
                async options => {
                    let cwd: string;
                    try {
                        cwd = await parseCwd(options.cwd);
                    } catch (error) {
                        throw new ExpectedError('Invalid --cwd', { cause: error });
                    }
                    try {
                        const results = await loadAndPopulateFiles(
                            {
                                filePath: options.filePath,
                            },
                            {
                                cwd,
                                targetDir: options.targetDir,
                                check: options.write === true ? false : options.check,
                                unsafeCheckInCi: options.unsafeCheckInCi,
                                dryRun: options.dryRun,
                                clean: options.clean,
                                unsafeCleanUnlisted: options.unsafeCleanUnlisted,
                                force: options.force,
                                manifest: options.manifest,
                            }
                        );
                        if (options.dryRun) {
                            for (const result of results) {
                                if (result.updated) {
                                    console.log(`${result.filePath}: ${result.reason}`);
                                }
                            }
                        }
                    } catch (error) {
                        throw toCliError(error);
                    }
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
