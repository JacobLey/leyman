import type { Command, LifecycleCommandInput } from './lib/types.js';
import { createProjectGraphAsync, workspaceRoot } from '@nx/devkit';
import { bind } from 'haywire';
import { NxLifecycleCheckError, NxLifecycleError } from '#internal/lifecycle/errors.js';
import { lifecycleInternal } from '#internal/lifecycle/lifecycle-internal.js';
import { commandId } from './lib/types.js';

interface LifecycleCommandExtendedInput extends LifecycleCommandInput {
    configFile: string;
    write: boolean | undefined;
    check: boolean | undefined;
    unsafeCheckInCi: boolean | undefined;
    dryRun: boolean | undefined;
    allowUnusedBindings: boolean | undefined;
}

/**
 * Main `nx-lifecycle` command
 */
export const lifecycleCommand: Command<LifecycleCommandExtendedInput> = {
    command: ['$0', 'lifecycle'],
    describe: 'Inject Nx targets as high level workflows',
    builder: yargs =>
        yargs
            .options({
                configFile: {
                    // The form the README uses, which `--help` then lists too
                    alias: 'config-file',
                    describe: 'Config file with `stages` and `bindings`',
                    type: 'string',
                    default: 'lifecycle.json',
                },
                write: {
                    describe:
                        'Write the files. Without it, nothing is written, and any file that is not up to date fails, unless the config file says otherwise',
                    type: 'boolean',
                },
                check: {
                    describe:
                        'Fail if any file is not up to date, as without --write. --no-check is the same as --write',
                    type: 'boolean',
                    alias: 'ci',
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
                        'Do not write files, and do not fail on any that are not up to date either, unless --check is given. Defaults to the config file',
                    type: 'boolean',
                },
                allowUnusedBindings: {
                    alias: 'allow-unused-bindings',
                    describe:
                        'Accept a binding whose target no project has. Defaults to the config file',
                    type: 'boolean',
                },
            })
            // None has a default, so a flag that is given as false still conflicts
            .conflicts('write', 'check')
            .conflicts('unsafeCheckInCi', ['write', 'check'])
            .strict(),
    handler: async options => {
        const check = options.write === true ? false : options.check;
        const projectGraph = await createProjectGraphAsync();
        try {
            await lifecycleInternal(
                {
                    configFile: options.configFile,
                    cwd: options.cwd,
                    // A flag not given is left out, so the config file decides
                    ...(check !== undefined && { check }),
                    ...(options.unsafeCheckInCi !== undefined && {
                        unsafeCheckInCi: options.unsafeCheckInCi,
                    }),
                    ...(options.dryRun !== undefined && { dryRun: options.dryRun }),
                    ...(options.allowUnusedBindings !== undefined && {
                        allowUnusedBindings: options.allowUnusedBindings,
                    }),
                },
                {
                    root: workspaceRoot,
                    projects: Object.values(projectGraph.nodes).map(node => ({
                        name: node.name,
                        root: node.data.root,
                        targets: node.data.targets,
                    })),
                }
            );
        } catch (err) {
            if (err instanceof NxLifecycleCheckError) {
                console.error(err.summary);
                console.error('To update them, run the same command with --write');
                process.exitCode = 1;
                return;
            }
            // A problem in the config or the workspace's files: the message says what to change, so a stack trace is
            // only noise
            if (err instanceof NxLifecycleError) {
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
