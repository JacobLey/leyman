import os from 'node:os';
import { Stryker } from '@stryker-mutator/core';
import yargs from 'yargs';
import { EntryScript, ExpectedError } from 'entry-script';
import { mutationConfig, MutationConfigError } from './lib/config.js';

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
 * The leyman-mutation CLI. Run `./bin.mjs --help` for options.
 */
export default class Cli extends EntryScript {
    /**
     * Entry point to CLI script.
     *
     * @param argv - process arguments
     */
    public static override async main(argv: string[]): Promise<void> {
        await yargs()
            .scriptName('leyman-mutation')
            .strict()
            .help()
            .alias('help', 'info')
            .version(false)
            .command(
                '$0',
                'Mutation test the package in the current directory with StrykerJS, and report each mutant no test killed',
                command =>
                    command
                        .options({
                            mutate: {
                                describe:
                                    'Mutate only these files instead of all of src/ (src/lib/foo.ts, or src/lib/foo.ts:10-20 for a range of lines)',
                                type: 'string',
                                array: true,
                            },
                            concurrency: {
                                describe:
                                    'Test runner processes (default 4): fewer on a machine shared with other heavy work',
                                type: 'number',
                            },
                        })
                        .strict(),
                async options => {
                    // StrykerJS's worker processes inherit it, so a test can tell it shares one copy of the package
                    // with every mutant (and must not write into it)
                    // eslint-disable-next-line n/no-process-env -- Read by the tests StrykerJS runs
                    process.env.LEYMAN_MUTATION = '1';
                    let config: Awaited<ReturnType<typeof mutationConfig>>;
                    try {
                        config = await mutationConfig({
                            packageRoot: process.cwd(),
                            tempRoot: os.tmpdir(),
                            mutate: options.mutate,
                            concurrency: options.concurrency,
                        });
                    } catch (error) {
                        if (error instanceof MutationConfigError) {
                            throw new ExpectedError(error.message, { cause: error });
                        }
                        throw error;
                    }
                    const stryker = new Stryker(config.options);
                    await stryker.runMutationTest();
                    console.log(
                        `Reports: ${config.paths.htmlReport}\n         ${config.paths.jsonReport}`
                    );
                }
            )
            .parseAsync(argv, {}, yargsOutput);
    }
}
