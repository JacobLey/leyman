import type { LifecycleExplanation } from 'lifecycle-planner';
import type { Command, TurboLifecycleCommandInput } from './lib/types.js';
import { bind } from 'haywire';
import { formatExplanation } from 'lifecycle-planner';
import { TurboLifecycleError } from '#internal/lib/errors.js';
import { explainPackage } from '#internal/lib/explain.js';
import { commandId } from './lib/types.js';

interface ExplainCommandExtendedInput extends TurboLifecycleCommandInput {
    package: string;
    stage: string | undefined;
    configFile: string;
}

/**
 * Prints the stages of a package in the order Turborepo runs them, with the tasks bound to each hook.
 */
export const explainCommand: Command<ExplainCommandExtendedInput> = {
    command: 'explain <package> [stage]',
    describe: 'Print what Turborepo runs, in which order, for the stages of a package',
    builder: yargs =>
        yargs
            .positional('package', {
                describe: 'Name of the package',
                type: 'string',
                demandOption: true,
            })
            .positional('stage', {
                describe: 'Only explain this stage, and the stages it runs after',
                type: 'string',
            })
            .options({
                configFile: {
                    describe: 'Config file with `stages` and `bindings`',
                    type: 'string',
                    default: 'lifecycle.json',
                },
            })
            .strict(),
    handler: async options => {
        let explanation: LifecycleExplanation;
        try {
            explanation = await explainPackage({
                cwd: options.cwd,
                configFile: options.configFile,
                package: options.package,
                stage: options.stage,
            });
        } catch (err) {
            // A problem in the workspace's files, or a mistyped package or stage, which a stack trace would bury
            if (err instanceof TurboLifecycleError) {
                console.error(err.message);
                process.exitCode = 1;
                return;
            }
            throw err;
        }

        console.log(formatExplanation(explanation, { packages: 'packages' }));
    },
};

export const explainCommandBinding = bind(commandId).withInstance(cli =>
    cli.command(explainCommand)
);
