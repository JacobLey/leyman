import type { Command, TurboLifecycleCommandInput } from './lib/types.js';
import { isCI } from 'ci-info';
import { bind } from 'haywire';
import { TurboLifecycleError } from '#internal/lib/errors.js';
import { runLifecycle } from '#internal/lib/lifecycle.js';
import { commandId } from './lib/types.js';

interface LifecycleCommandExtendedInput extends TurboLifecycleCommandInput {
    configFile: string;
    check: boolean;
    dryRun: boolean;
}

/**
 * Main `turbo-lifecycle` command
 */
export const lifecycleCommand: Command<LifecycleCommandExtendedInput> = {
    command: ['$0', 'lifecycle'],
    describe: 'Write lifecycle stages and the tasks bound to them into turbo.json',
    builder: yargs =>
        yargs
            .options({
                configFile: {
                    describe: 'Config file with `stages` and `bindings`',
                    type: 'string',
                    default: 'lifecycle.json',
                },
                check: {
                    describe: 'Write nothing, and fail if a file is out of date',
                    type: 'boolean',
                    default: isCI,
                    alias: 'ci',
                },
                dryRun: {
                    describe: 'Write nothing',
                    type: 'boolean',
                    default: false,
                },
            })
            .strict(),
    handler: async options => {
        try {
            await runLifecycle({
                cwd: options.cwd,
                configFile: options.configFile,
                check: options.check,
                dryRun: options.dryRun,
            });
        } catch (err) {
            // A problem in the workspace's files: the message says what to change, so a stack trace is only noise
            if (err instanceof TurboLifecycleError) {
                console.error(err.message);
                process.exitCode = 1;
                return;
            }
            throw err;
        }
    },
};

export const lifecycleCommandBinding = bind(commandId).withInstance(cli =>
    cli.command(lifecycleCommand)
);
