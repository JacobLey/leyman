import Path from 'node:path';
import yargs from 'yargs';
import { EntryScript } from 'entry-script';
import { readAccepted } from './lib/accept.js';
import { checkPackage } from './lib/check-package.js';
import { CheckPackageError } from './lib/errors.js';
import { packManagers } from './lib/root.js';
import { profiles } from './lib/types-resolution.js';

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
 * Check-package CLI. Run `./bin.mjs --help` for options.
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
            .scriptName('check-package')
            .strict()
            .help()
            .version(packageJson.default.version)
            .command(
                '$0',
                'Check a package exactly as it would be published',
                command =>
                    command
                        .options({
                            cwd: {
                                describe: 'The package directory',
                                type: 'string',
                                default: '.',
                            },
                            root: {
                                describe:
                                    'The workspace root. Defaults to the nearest directory with a lockfile',
                                type: 'string',
                            },
                            packWith: {
                                alias: 'pack-with',
                                describe:
                                    "The package manager that packs it. Defaults to the root lockfile's",
                                choices: packManagers,
                            },
                            profile: {
                                describe:
                                    'The module resolutions every entry point must work under',
                                choices: Object.keys(profiles) as (keyof typeof profiles)[],
                                default: 'strict' as const,
                            },
                            notPublished: {
                                alias: 'not-published',
                                describe:
                                    'A top-level path that is never published, besides the defaults',
                                type: 'array',
                                string: true,
                            },
                            floorTsconfig: {
                                alias: 'floor-tsconfig',
                                describe:
                                    'The config tsconfig.json must extend, with {major} for the support floor: a package specifier, or a path relative to the root starting with ./',
                                type: 'string',
                            },
                            tsc: {
                                describe: 'Path of tsc. Defaults to the nearest installed one',
                                type: 'string',
                            },
                            accept: {
                                describe:
                                    'A JSON file of problems to accept: [{ "problem": "<as reported>", "reason": "<why>" }]',
                                type: 'string',
                            },
                        })
                        .strict(),
                async options => {
                    let result: Awaited<ReturnType<typeof checkPackage>>;
                    try {
                        result = await checkPackage({
                            cwd: options.cwd,
                            ...(options.root !== undefined && { root: options.root }),
                            ...(options.packWith !== undefined && { packWith: options.packWith }),
                            profile: options.profile,
                            notPublished: [
                                ...(options.notPublished ?? []),
                                // Only for this check, wherever it is
                                ...(options.accept === undefined
                                    ? []
                                    : [Path.relative(options.cwd, options.accept)]),
                            ],
                            ...(options.floorTsconfig !== undefined && {
                                floorTsconfig: options.floorTsconfig,
                            }),
                            ...(options.tsc !== undefined && { tsc: options.tsc }),
                            ...(options.accept !== undefined && {
                                accept: await readAccepted(options.accept),
                            }),
                        });
                    } catch (error) {
                        // The check couldn't run, and the message says why, so a stack trace is only noise
                        if (error instanceof CheckPackageError) {
                            console.error(error.message);
                            process.exitCode = 1;
                            return;
                        }
                        throw error;
                    }
                    const { filesOnly, problems, suggestions } = result;
                    for (const suggestion of suggestions) {
                        console.log(suggestion);
                    }
                    if (problems.length > 0) {
                        console.error(problems.join('\n'));
                        process.exitCode = 1;
                    } else {
                        const name = Path.basename(Path.resolve(options.cwd));
                        console.log(
                            filesOnly
                                ? `${name}: has no entry point, and publint, the floor, the peer ranges, the published files and the README found no problems`
                                : `${name}: publint, attw, the floor, the peer ranges, the published files, the README, the imports and tsc found no problems`
                        );
                    }
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
