import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { parseCwd } from 'parse-cwd';
import { barrelify } from './barrelify-api.js';
import { BarrelifyCheckError, BarrelifyNoBarrelsError } from './lib/errors.js';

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
 * Barrelify CLI. Run `./bin.mjs --help` for options.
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
            .scriptName('barrelify')
            .option({
                cwd: {
                    type: 'string',
                    default: '.',
                    describe: 'Current working directory',
                },
                ignore: {
                    describe: 'Globs of index files to skip (not rewritten)',
                    type: 'array',
                    string: true,
                },
                exclude: {
                    describe: 'Globs of files to leave out of barrels (not exported)',
                    type: 'array',
                    string: true,
                },
            })
            .strict()
            .help()
            .alias('help', 'info')
            .version(packageJson.default.version)
            .command(
                ['$0', 'barrel'],
                'Check index.ts barrel files, or write them with --write',
                command =>
                    command
                        .options({
                            write: {
                                describe:
                                    'Write the files. Without it, nothing is written, and any barrel that is not up to date fails',
                                type: 'boolean',
                            },
                            check: {
                                alias: 'ci',
                                describe:
                                    'Fail if any barrel is not up to date, as without --write. --no-check is the same as --write',
                                type: 'boolean',
                            },
                            unsafeCheckInCi: {
                                alias: 'unsafe-check-in-ci',
                                describe:
                                    'Check in CI, and write anywhere else, so what the command does depends on where it runs',
                                type: 'boolean',
                            },
                            dryRun: {
                                alias: 'dry-run',
                                describe:
                                    'Print the barrels that would change, without writing them or failing, unless --check is given',
                                type: 'boolean',
                                default: false,
                            },
                            unsafeAllowNone: {
                                alias: 'unsafe-allow-none',
                                describe:
                                    'Pass when there is no barrel, for a script that runs in every package',
                                type: 'boolean',
                                default: false,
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
                        const changed = await barrelify({
                            cwd,
                            check: options.write === true ? false : options.check,
                            unsafeCheckInCi: options.unsafeCheckInCi,
                            dryRun: options.dryRun,
                            ignore: options.ignore,
                            exclude: options.exclude,
                            unsafeAllowNone: options.unsafeAllowNone,
                        });
                        for (const filePath of changed) {
                            console.log(filePath);
                        }
                    } catch (error) {
                        if (error instanceof BarrelifyCheckError) {
                            for (const filePath of error.files) {
                                console.log(filePath);
                            }
                            // The error itself is left out, as it says what to pass to the function
                            throw new ExpectedError(
                                'Barrel files are out of date. To update them, run the same command with --write'
                            );
                        }
                        if (error instanceof BarrelifyNoBarrelsError) {
                            throw new ExpectedError(
                                `No barrel files in ${error.cwd}. If that is fine, run the same command with --unsafe-allow-none`
                            );
                        }
                        throw error;
                    }
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
