import Path from 'node:path';
import { YAMLError } from 'yaml';
import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { GeneratedSignatureManifestError } from 'generated-signature';
import { parseCwd } from 'parse-cwd';
import { PopulateFilesCheckError, PopulateFilesOwnershipError } from 'populate-files';
import { generateFile, geneverFile } from './genever-file.js';
import { defaultTypedMinItems, readTypedMinItems } from './lib/convert.js';
import { GeneverError, GeneverOutputError, GeneverStrictModeError } from './lib/errors.js';
import { hostFilter } from './lib/hosts.js';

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
 * Whether an error is from a system call, such as reading a file that doesn't exist.
 *
 * @param error - a caught value
 * @returns true for a Node.js system error
 */
const isSystemError = (error: unknown): boolean =>
    Error.isError(error) && typeof (error as { syscall?: unknown }).syscall === 'string';

/**
 * Wraps an error the user caused (in the input, its files, the output file or the environment) in an
 * `ExpectedError` saying what to do, so it prints without a stack. Anything else is a bug, in genever or in code the
 * project's own Prettier config runs, returned as is for its stack.
 *
 * @param error - what `geneverFile` threw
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
            'The output file may hold edits, so it was not overwritten. Pass --force to overwrite it, or --output to write another',
            { cause: error }
        );
    }
    if (error instanceof GeneverStrictModeError) {
        return new ExpectedError(
            `Could not generate types for ${input}. If a keyword is one your tools add, allow it with --allow-keyword. For a schema you do not control, pass --no-strict`,
            { cause: error }
        );
    }
    if (error instanceof GeneratedSignatureManifestError) {
        return new ExpectedError('Invalid --manifest', { cause: error });
    }
    const isExpected =
        error instanceof GeneverError ||
        error instanceof GeneverOutputError ||
        error instanceof SyntaxError ||
        error instanceof YAMLError ||
        isSystemError(error);
    return isExpected
        ? new ExpectedError(`Could not generate types for ${input}`, { cause: error })
        : error;
};

/**
 * The genever CLI. Run `./bin.mjs --help` for options.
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
            .scriptName('genever')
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
                'Check the TypeScript types generated from a JSON Schema file, or the schemas of an OpenAPI document, or write them with --write',
                command =>
                    command
                        .positional('input', {
                            describe:
                                'Path to the JSON Schema file, or OpenAPI document. A .yaml or .yml file is read as YAML',
                            type: 'string',
                            demandOption: true,
                        })
                        .options({
                            output: {
                                alias: 'o',
                                describe:
                                    'Path of the TypeScript file to write, or - to print it. Defaults to the input path, with a .ts extension',
                                type: 'string',
                            },
                            name: {
                                describe:
                                    'Name of the root schema type. Not used for an OpenAPI document',
                                type: 'string',
                                default: 'Schema',
                            },
                            strict: {
                                describe:
                                    'Fail on likely mistakes in the schema, such as unknown keywords. Disable with --no-strict',
                                type: 'boolean',
                                default: true,
                            },
                            allowKeyword: {
                                alias: 'allow-keyword',
                                describe:
                                    'Allow this unknown keyword in strict mode, e.g. markdownDescription. Repeat for more keywords',
                                type: 'string',
                                array: true,
                                nargs: 1,
                            },
                            openApi30: {
                                alias: 'open-api-30',
                                describe:
                                    "Read the schema as an OpenAPI 3.0 schema, which allows nullable and example. An OpenAPI document's own version is used instead",
                                type: 'boolean',
                                default: false,
                            },
                            openObjects: {
                                alias: 'open-objects',
                                describe:
                                    'Give an object schema without additionalProperties an index signature, [key: string]: unknown, so every value it accepts type-checks',
                                type: 'boolean',
                                default: false,
                            },
                            parameterDefaults: {
                                alias: 'parameter-defaults',
                                describe:
                                    "With an OpenAPI document, also write OperationRequest: what a handler gets once a validator fills in parameters' defaults",
                                type: 'boolean',
                                default: false,
                            },
                            typedMinItems: {
                                alias: 'typed-min-items',
                                describe:
                                    'Largest minItems typed as required items, e.g. [T, ...T[]] for minItems 1. 0 turns it off',
                                type: 'number',
                                default: defaultTypedMinItems,
                            },
                            fetch: {
                                describe:
                                    'Load URLs the schema references. Disable with --no-fetch to load only files',
                                type: 'boolean',
                                default: true,
                            },
                            fetchHost: {
                                alias: 'fetch-host',
                                describe:
                                    'Load only URLs of this host, e.g. example.com, localhost:8080, or *.example.com for its subdomains. Repeat for more hosts',
                                type: 'string',
                                array: true,
                                // One each time, or it would take the input after it as another
                                nargs: 1,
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
                                    "Overwrite the output file even if genever didn't write it or, with --signed or --manifest, if it was edited",
                                type: 'boolean',
                                default: false,
                            },
                            manifest: {
                                describe:
                                    'Record the output, and hashes of its inputs, in this manifest. An output still matching it is up to date without fetching URLs, except with --write',
                                type: 'string',
                            },
                        })
                        // Neither has a default, so a flag that is given as false still conflicts
                        .conflicts('write', 'check')
                        .strict(),
                async options => {
                    // Checked here rather than in a builder `.check()`, whose failure still runs the handler when
                    // `parseAsync` is given a callback: https://github.com/yargs/yargs/issues/1975
                    // @drop-when released https://github.com/yargs/yargs/issues/1975 tagged v*
                    if (!options.fetch && options.fetchHost !== undefined) {
                        throw new ExpectedError(
                            '--fetch-host loads URLs, which --no-fetch disables'
                        );
                    }
                    if (!options.strict && options.allowKeyword !== undefined) {
                        throw new ExpectedError(
                            '--allow-keyword is about strict mode, which --no-strict disables'
                        );
                    }
                    let cwd: string;
                    try {
                        cwd = await parseCwd(options.cwd);
                    } catch (error) {
                        throw new ExpectedError('Invalid --cwd', { cause: error });
                    }
                    try {
                        hostFilter(options.fetchHost ?? true);
                    } catch (error) {
                        throw new ExpectedError('Invalid --fetch-host', { cause: error });
                    }
                    try {
                        readTypedMinItems(options.typedMinItems);
                    } catch (error) {
                        throw new ExpectedError('Invalid --typed-min-items', { cause: error });
                    }

                    const generateOptions = {
                        allowKeywords: options.allowKeyword ?? [],
                        fetch: options.fetch ? (options.fetchHost ?? true) : false,
                        name: options.name,
                        openApi30: options.openApi30,
                        openObjects: options.openObjects,
                        parameterDefaults: options.parameterDefaults,
                        strict: options.strict,
                        typedMinItems: options.typedMinItems,
                    };
                    if (options.output === '-') {
                        const [outputOption] = Object.entries({
                            '--write': options.write,
                            '--check': options.check,
                            '--dry-run': options.dryRun,
                            '--force': options.force,
                            '--manifest': options.manifest !== undefined,
                            '--signed': options.signed,
                        }).find(([, isGiven]) => isGiven === true) ?? [null];
                        if (outputOption !== null) {
                            throw new ExpectedError(
                                `${outputOption} is about the output file, which --output - doesn't write`
                            );
                        }
                        try {
                            const { content } = await generateFile(
                                Path.resolve(cwd, options.input),
                                generateOptions
                            );
                            process.stdout.write(content);
                        } catch (error) {
                            throw toCliError(error, options.input);
                        }
                        return;
                    }

                    try {
                        const { output, updated } = await geneverFile(options.input, {
                            ...generateOptions,
                            // A dry run writes nothing either way, so it only checks when asked to
                            check:
                                options.write === true ? false : (options.check ?? !options.dryRun),
                            cwd,
                            dryRun: options.dryRun,
                            force: options.force,
                            signed: options.signed,
                            ...(options.manifest !== undefined && { manifest: options.manifest }),
                            ...(options.output !== undefined && { output: options.output }),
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
