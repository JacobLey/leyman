import type { Command, TurboLifecycleCommandInput } from './lib/types.js';
import { bind } from 'haywire';
import { TurboLifecycleError } from '#internal/lib/errors.js';
import { runLifecycle } from '#internal/lib/lifecycle.js';
import { commandId } from './lib/types.js';

interface LifecycleCommandExtendedInput extends TurboLifecycleCommandInput {
    configFile: string;
    write: boolean | undefined;
    check: boolean | undefined;
    dryRun: boolean;
}

/**
 * Main `turbo-lifecycle` command
 */
export const lifecycleCommand: Command<LifecycleCommandExtendedInput> = {
    command: ['$0', 'lifecycle'],
    describe:
        'Check the lifecycle stages and the tasks bound to them in turbo.json, or write them with --write',
    builder: yargs =>
        yargs
            .options({
                configFile: {
                    describe: 'Config file with `stages` and `bindings`',
                    type: 'string',
                    default: 'lifecycle.json',
                },
                write: {
                    describe:
                        'Write the files. Without it, nothing is written, and any file that is out of date fails',
                    type: 'boolean',
                },
                check: {
                    describe:
                        'Fail if any file is out of date, as without --write. --no-check is the same as --write',
                    type: 'boolean',
                    alias: 'ci',
                },
                dryRun: {
                    describe:
                        'Print which files would change, without writing them or failing, unless --check is given',
                    type: 'boolean',
                    default: false,
                },
            })
            // Neither has a default, so a flag that is given as false still conflicts
            .conflicts('write', 'check')
            .strict(),
    handler: async options => {
        try {
            await runLifecycle({
                cwd: options.cwd,
                configFile: options.configFile,
                // A dry run writes nothing either way, so it only checks when asked to
                check: options.write === true ? false : (options.check ?? !options.dryRun),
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
