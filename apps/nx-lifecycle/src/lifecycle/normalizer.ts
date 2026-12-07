import type { LifecycleOptions, LifecycleOptionsOrConfig } from './schema.js';
import type { NxContext } from './types.js';
import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { isCI } from 'ci-info';
import { parseCwd } from 'parse-cwd';
import { getErrorMessage, hasCode } from 'unknown-error';
import { NxLifecycleError } from './errors.js';
import { lifecycleOptionsValidator } from './schema.js';

export interface NormalizedOptions {
    check: boolean;
    dryRun: boolean;
    /**
     * Workspace root, whose formatter config formats the files written.
     */
    workspaceRoot: string;
    nxJsonPath: string;
    packageJsonPaths: { name: string; path: string }[];
    stages: LifecycleOptions['stages'];
    bindings: LifecycleOptions['bindings'];
}

/**
 * Options passed directly, or loaded from a config file.
 *
 * @param options - options, or where to load them from
 * @returns stages and bindings, with any options passed directly
 * @rejects {NxLifecycleError} when `cwd` doesn't exist, or the config file is missing or invalid
 */
export const loadOptions = async (options: LifecycleOptionsOrConfig): Promise<LifecycleOptions> => {
    if ('stages' in options) {
        return options;
    }

    let cwd: string;
    try {
        cwd = await parseCwd(options.cwd);
    } catch (err) {
        throw new NxLifecycleError(
            `${getErrorMessage(err)}. Set cwd (--cwd) to the directory the config file is in`,
            { cause: err }
        );
    }
    const configPath = Path.join(cwd, options.configFile ?? './lifecycle.json');
    const file = Path.relative(cwd, configPath);

    let text: string;
    try {
        text = await readFile(configPath, 'utf8');
    } catch (err) {
        if (hasCode(err, 'ENOENT')) {
            throw new NxLifecycleError(
                `${file} not found in ${cwd}. Create it with your stages and bindings, or set configFile (--config-file) to its path`,
                { cause: err }
            );
        }
        throw new NxLifecycleError(
            `${configPath} is not a readable file: ${getErrorMessage(err)}`,
            {
                cause: err,
            }
        );
    }

    let parsedConfig: unknown;
    try {
        parsedConfig = JSON.parse(text);
        lifecycleOptionsValidator.assert(parsedConfig);
    } catch (err) {
        throw new NxLifecycleError(
            `${file} is not a valid lifecycle config: ${getErrorMessage(err)}`,
            { cause: err }
        );
    }
    return {
        ...parsedConfig,
        ...options,
    };
};

/**
 * Standardizes the options passed to this executor,
 * based on input, reasonable defaults, and project state.
 *
 * @param options - options provided directly, or where to load them from
 * @param context - workspace root and projects
 * @returns options with defaults and file paths resolved
 */
export const normalizeOptions = async (
    options: LifecycleOptionsOrConfig,
    context: NxContext
): Promise<NormalizedOptions> => {
    const loadedOptions = await loadOptions(options);

    return {
        check: loadedOptions.check ?? isCI,
        dryRun: loadedOptions.dryRun ?? false,
        workspaceRoot: context.root,
        nxJsonPath: Path.join(context.root, 'nx.json'),
        packageJsonPaths: context.projects.map(project => ({
            name: project.name,
            path: Path.join(context.root, project.root, 'project.json'),
        })),
        stages: loadedOptions.stages,
        bindings: loadedOptions.bindings,
    };
};
