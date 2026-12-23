import type { LifecycleExplanation } from '#internal/lifecycle/explain.js';
import type { LifecyclePlan } from '#internal/lifecycle/processor.js';
import type { Command, LifecycleCommandInput } from './lib/types.js';
import Path from 'node:path';
import { createProjectGraphAsync, readJsonFile, workspaceRoot } from '@nx/devkit';
import { bind } from 'haywire';
import { getErrorMessage } from 'unknown-error';
import { explainLifecycle, formatExplanation } from '#internal/lifecycle/explain.js';
import { loadOptions } from '#internal/lifecycle/normalizer.js';
import { planLifecycle } from '#internal/lifecycle/processor.js';
import { planPluginOptions } from '#internal/plugin/lifecycle-plugin.js';
import { commandId } from './lib/types.js';

interface ExplainCommandExtendedInput extends LifecycleCommandInput {
    project: string;
    stage: string | undefined;
    configFile: string | undefined;
}

interface PluginEntry {
    plugin: string;
    options?: unknown;
}

interface NxJsonPlugins {
    plugins?: (string | PluginEntry)[];
}

/**
 * The config file that was asked for. Otherwise what Nx runs: the plugin's options, or else the default config file of the
 * executor. Nx has already rejected the plugin without options, when it built the project graph.
 *
 * @param options - command options
 * @param options.cwd - directory the config file is resolved from
 * @param options.configFile - config file, instead of what Nx runs
 * @returns lifecycle targets and bindings
 * @rejects {Error} when the config file is missing or invalid, or its stages and bindings are inconsistent
 */
const loadPlan = async ({
    cwd,
    configFile,
}: Pick<ExplainCommandExtendedInput, 'configFile' | 'cwd'>): Promise<LifecyclePlan> => {
    if (configFile !== undefined) {
        return planLifecycle(await loadOptions({ cwd, configFile }));
    }

    const { plugins = [] } = readJsonFile<NxJsonPlugins>(Path.join(workspaceRoot, 'nx.json'));
    const plugin = plugins.find(
        (entry): entry is PluginEntry =>
            typeof entry !== 'string' && entry.plugin === 'nx-lifecycle/plugin'
    );
    if (plugin) {
        return planPluginOptions(
            // Validated by the plugin
            plugin.options as Parameters<typeof planPluginOptions>[0]
        );
    }

    return planLifecycle(await loadOptions({ cwd }));
};

/**
 * Prints the stages of a project in the order they run, with the targets bound to each hook.
 */
export const explainCommand: Command<ExplainCommandExtendedInput> = {
    command: 'explain <project> [stage]',
    describe: 'Print what runs, in which order, for the stages of a project',
    builder: yargs =>
        yargs
            .positional('project', {
                describe: 'Name of the Nx project',
                type: 'string',
                demandOption: true,
            })
            .positional('stage', {
                describe: 'Only explain this stage, and the stages it runs after',
                type: 'string',
            })
            .options({
                configFile: {
                    // The form the README uses, which `--help` then lists too
                    alias: 'config-file',
                    describe:
                        'Config file to explain. Defaults to the options of the plugin in nx.json, or else to lifecycle.json',
                    type: 'string',
                },
            })
            .strict(),
    handler: async options => {
        const graph = await createProjectGraphAsync();

        let explanation: LifecycleExplanation;
        try {
            explanation = explainLifecycle({
                plan: await loadPlan(options),
                graph,
                project: options.project,
                ...(options.stage !== undefined && { stage: options.stage }),
            });
        } catch (err) {
            // A problem in the config, or a mistyped project or stage: the message says what to change, so a stack trace
            // would only bury it
            console.error(getErrorMessage(err));
            process.exitCode = 1;
            return;
        }

        console.log(formatExplanation(explanation));
    },
};

export const explainCommandBinding = bind(commandId).withInstance(cli =>
    cli.command(explainCommand)
);
