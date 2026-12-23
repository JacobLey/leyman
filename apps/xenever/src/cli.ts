import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { GeneratedSignatureManifestError } from 'generated-signature';
import { parseCwd } from 'parse-cwd';
import { PopulateFilesCheckError, PopulateFilesOwnershipError } from 'populate-files';
import { xeneverFile } from './lib/codegen/xenever-file.js';
import { XeneverError } from './lib/errors.js';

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
 * Reads `--catalog` entries, each `<location>=<path>`. The path follows the last `=`, as a `schemaLocation` URL
 * may hold one in its query.
 *
 * @param entries - the entries as given
 * @returns the catalog, or the problem with an entry
 */
const readCatalog = (
    entries: readonly string[]
): { readonly catalog: Readonly<Record<string, string>> } | { readonly error: string } => {
    const catalog: Record<string, string> = {};
    for (const entry of entries) {
        const separator = entry.lastIndexOf('=');
        const location = entry.slice(0, Math.max(0, separator));
        const path = entry.slice(separator + 1);
        if (separator === -1 || !location || !path) {
            return { error: `--catalog ${JSON.stringify(entry)} is not <location>=<path>` };
        }
        if (Object.hasOwn(catalog, location)) {
            return { error: `--catalog maps ${JSON.stringify(location)} twice` };
        }
        catalog[location] = path;
    }
    return { catalog };
};

/**
 * Whether an error is from a system call, such as writing to a path that is a directory.
 *
 * @param error - a caught value
 * @returns true for a Node.js system error
 */
const isSystemError = (error: unknown): boolean => Error.isError(error) && 'syscall' in error;

/**
 * Wraps an error the user caused (in the XSD, the files it reads, the manifest or the output file) in an
 * `ExpectedError` saying what to do, so it prints without a stack. Anything else is a bug, in xenever or in code
 * the project's own Prettier config runs, returned as is for its stack.
 *
 * @param error - what `xeneverFile` threw
 * @param input - the input, as given
 * @returns the error to throw
 */
const toCliError = (error: unknown, input: string): unknown => {
    if (error instanceof PopulateFilesCheckError) {
        return new ExpectedError(
            `${error.message}
To update it, run the same command with --write`
        );
    }
    if (error instanceof PopulateFilesOwnershipError) {
        return new ExpectedError(
            'The output file may hold edits, so it was not overwritten. Pass --force to overwrite it',
            { cause: error }
        );
    }
    if (error instanceof GeneratedSignatureManifestError) {
        return new ExpectedError('Invalid --manifest', { cause: error });
    }
    if (error instanceof XeneverError || isSystemError(error)) {
        return new ExpectedError(`Could not generate a schema for ${input}`, { cause: error });
    }
    return error;
};

/**
 * The xenever CLI. Run `./bin.mjs --help` for options.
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
            .scriptName('xenever')
            .option({
                cwd: {
                    type: 'string',
                    default: '.',
                    describe: 'Current working directory',
                },
            })
            .strict()
            .help()
            .alias('help', 'info')
            .version(packageJson.default.version)
            .command(
                '$0 <input>',
                'Check the TypeScript schema generated from an XSD and the files it includes and imports, with the types of its values, or write it with --write',
                command =>
                    command
                        .positional('input', {
                            describe: 'Path to the XSD',
                            type: 'string',
                            demandOption: true,
                        })
                        .options({
                            output: {
                                alias: 'o',
                                describe:
                                    'Path of the TypeScript file to write. Defaults to the input path, with a .ts extension',
                                type: 'string',
                            },
                            write: {
                                describe:
                                    'Write the output file. Without it, nothing is written, and a file that is out of date fails',
                                type: 'boolean',
                            },
                            check: {
                                alias: 'ci',
                                describe:
                                    'Fail if the output file is out of date, as without --write. --no-check is the same as --write',
                                type: 'boolean',
                            },
                            dryRun: {
                                alias: 'dry-run',
                                describe:
                                    'Print the path of the output file if it would change, without writing it or failing, unless --check is given',
                                type: 'boolean',
                                default: false,
                            },
                            signed: {
                                describe:
                                    'Sign the output file, and refuse to overwrite it if it was edited or is not signed',
                                type: 'boolean',
                                default: false,
                            },
                            force: {
                                describe:
                                    'With --signed or --manifest, overwrite the output file even if it was edited',
                                type: 'boolean',
                                default: false,
                            },
                            manifest: {
                                describe:
                                    'Record the output, and hashes of every XSD read, in this manifest',
                                type: 'string',
                            },
                            bigint: {
                                describe:
                                    'Read xs:integer, xs:long and the other big integer types as bigint, rather than number',
                                type: 'boolean',
                                default: false,
                            },
                            ordered: {
                                describe:
                                    'A complex type, or an element with an anonymous type, whose children keep their order, in Clark notation: {namespace}local. Repeat for more',
                                type: 'string',
                                array: true,
                            },
                            unsafeIgnoreDerivedTypes: {
                                alias: 'unsafe-ignore-derived-types',
                                describe:
                                    'Give elements of complex types other than xs:anyType no types derived from their own, so values keep the shape of xenever 0.2.0, without `type`, and xsi:type on them can name only the declared type',
                                type: 'boolean',
                                default: false,
                            },
                            catalog: {
                                describe:
                                    'A local path for a schemaLocation or import namespace, as <location>=<path>. Repeat for more',
                                type: 'string',
                                array: true,
                            },
                        })
                        // Neither has a default, so a flag that is given as false still conflicts
                        .conflicts('write', 'check')
                        .strict(),
                async options => {
                    // Checked here rather than in a builder `.check()`, whose failure still runs the handler when
                    // `parseAsync` is given a callback: https://github.com/yargs/yargs/issues/1975
                    // @drop-when released https://github.com/yargs/yargs/issues/1975 tagged v*
                    const read = readCatalog(options.catalog ?? []);
                    if ('error' in read) {
                        throw new ExpectedError(read.error);
                    }
                    let cwd: string;
                    try {
                        cwd = await parseCwd(options.cwd);
                    } catch (error) {
                        throw new ExpectedError('Invalid --cwd', { cause: error });
                    }

                    try {
                        const { output, updated } = await xeneverFile(options.input, {
                            bigint: options.bigint,
                            catalog: read.catalog,
                            // A dry run writes nothing either way, so it only checks when asked to
                            check:
                                options.write === true ? false : (options.check ?? !options.dryRun),
                            cwd,
                            dryRun: options.dryRun,
                            force: options.force,
                            ...(options.manifest !== undefined && { manifest: options.manifest }),
                            ordered: options.ordered ?? [],
                            ...(options.output !== undefined && { output: options.output }),
                            signed: options.signed,
                            unsafeIgnoreDerivedTypes: options.unsafeIgnoreDerivedTypes,
                        });
                        if (updated) {
                            console.log(output);
                        }
                    } catch (error) {
                        throw toCliError(error, options.input);
                    }
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
