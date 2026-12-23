import type { Command, LifecycleCommandInput } from './lib/types.js';
import { createProjectGraphAsync, workspaceRoot } from '@nx/devkit';
import { bind } from 'haywire';
import { NxLifecycleError } from '#internal/lifecycle/errors.js';
import { lifecycleInternal } from '#internal/lifecycle/lifecycle-internal.js';
import { commandId } from './lib/types.js';

interface LifecycleCommandExtendedInput extends LifecycleCommandInput {
    configFile: string;
    ci: boolean | undefined;
    dryRun: boolean | undefined;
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
                ci: {
                    describe:
                        'Fail if file is not up to date. Implies --dry-run. Defaults to the config file, then to whether it runs in CI',
                    type: 'boolean',
                    alias: 'check',
                },
                dryRun: {
                    alias: 'dry-run',
                    describe: 'Do not write file. Defaults to the config file',
                    type: 'boolean',
                },
            })
            .strict(),
    handler: async options => {
        const projectGraph = await createProjectGraphAsync();
        try {
            await lifecycleInternal(
                {
                    configFile: options.configFile,
                    cwd: options.cwd,
                    // A flag not given is left out, so the config file decides
                    ...(options.ci !== undefined && { check: options.ci }),
                    ...(options.dryRun !== undefined && { dryRun: options.dryRun }),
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
