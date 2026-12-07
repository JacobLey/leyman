import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { checkReadme } from './lib/check.js';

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
 * The readme-typecheck CLI. Run `./bin.mjs --help` for options.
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
            .scriptName('readme-typecheck')
            .strict()
            .help()
            .alias('help', 'info')
            .version(packageJson.default.version)
            .command(
                '$0',
                "Type-check the TypeScript blocks of the README.md in the current directory against its package's built types",
                command =>
                    command
                        .options({
                            readme: {
                                describe: 'The README, relative to the current directory',
                                type: 'string',
                                default: 'README.md',
                            },
                        })
                        .strict(),
                options => {
                    const { checked, ignored, problems } = checkReadme({
                        packageRoot: process.cwd(),
                        readme: options.readme,
                    });
                    if (problems.length > 0) {
                        throw new ExpectedError(problems.join('\n'));
                    }
                    const unchecked = ignored > 0 ? `, ${ignored} not checked (@noErrors)` : '';
                    console.log(
                        `${options.readme}: ${checked} TypeScript block(s) compile${unchecked}`
                    );
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
