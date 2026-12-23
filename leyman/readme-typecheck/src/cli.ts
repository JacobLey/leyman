import { readdir } from 'node:fs/promises';
import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { checkReadme, packageDocuments } from './lib/check.js';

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
                "Type-check the TypeScript blocks of the README.md in the current directory, and of the UPGRADING.md beside it if there is one, against the package's built types",
                command =>
                    command
                        .options({
                            readme: {
                                describe:
                                    'Check this file instead, relative to the current directory',
                                type: 'string',
                            },
                        })
                        .strict(),
                async options => {
                    const packageRoot = process.cwd();
                    const entries = await readdir(packageRoot);
                    const files =
                        options.readme === undefined
                            ? packageDocuments.filter(
                                  file => file === 'README.md' || entries.includes(file)
                              )
                            : [options.readme];
                    const results = files.map(file => ({
                        file,
                        ...checkReadme({ packageRoot, readme: file }),
                    }));
                    const problems = results.flatMap(result => result.problems);
                    if (problems.length > 0) {
                        throw new ExpectedError(problems.join('\n'));
                    }
                    if (results.every(({ checked }) => checked === 0)) {
                        throw new ExpectedError(
                            `${files.join(' and ')}: no ts block to check, so the package needs no readme-typecheck`
                        );
                    }
                    for (const { file, checked, ignored } of results) {
                        const unchecked = ignored > 0 ? `, ${ignored} not checked (@noErrors)` : '';
                        console.log(`${file}: ${checked} TypeScript block(s) compile${unchecked}`);
                    }
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
