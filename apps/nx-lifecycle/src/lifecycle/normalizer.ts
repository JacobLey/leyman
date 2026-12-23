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
    /**
     * Whether `check` came from `unsafeCheckInCi`, which `check: false` can't be added to.
     */
    unsafeCheckInCi: boolean;
    dryRun: boolean;
    allowUnusedBindings: boolean;
    /**
     * Workspace root, whose formatter config formats the files written.
     */
    workspaceRoot: string;
    nxJsonPath: string;
    packageJsonPaths: { name: string; path: string }[];
    stages: LifecycleOptions['stages'];
    bindings: LifecycleOptions['bindings'];
}

type CheckOptions = Pick<LifecycleOptions, 'check' | 'unsafeCheckInCi'>;

/**
 * Refuses the two options that decide whether to check, when the same place sets both.
 *
 * @param options - options as passed, or as the config file has them
 * @throws {NxLifecycleError} if both `check` and `unsafeCheckInCi` are set
 */
const assertOneCheck = ({ check, unsafeCheckInCi }: CheckOptions): void => {
    if (unsafeCheckInCi === true && check !== undefined) {
        throw new NxLifecycleError(
            'unsafeCheckInCi does not apply with check, which already says whether to check. Remove one of them'
        );
    }
};

/**
 * Options passed directly, or loaded from a config file.
 *
 * @param options - options, or where to load them from
 * @returns stages and bindings, with any options passed directly
 * @rejects {NxLifecycleError} when `cwd` doesn't exist, the config file is missing or invalid, or `check` and
 *   `unsafeCheckInCi` are both set
 */
export const loadOptions = async (options: LifecycleOptionsOrConfig): Promise<LifecycleOptions> => {
    assertOneCheck(options);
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
        assertOneCheck(parsedConfig);
    } catch (err) {
        throw new NxLifecycleError(
            `${file} is not a valid lifecycle config: ${getErrorMessage(err)}`,
            { cause: err }
        );
    }
    const { check, unsafeCheckInCi, ...config } = parsedConfig;
    const isDecided = options.check !== undefined || options.unsafeCheckInCi === true;
    return {
        ...config,
        // Either option replaces both of the file's, as they answer the same question
        ...(!isDecided && check !== undefined && { check }),
        ...(!isDecided && unsafeCheckInCi !== undefined && { unsafeCheckInCi }),
        ...options,
    };
};

/**
 * Whether to check rather than write. Only an explicit `check: false` writes, unless `unsafeCheckInCi` leaves it to where
 * this runs. A dry run writes nothing either way, so it only checks when asked to.
 *
 * @param options - options, of which only one of `check` and `unsafeCheckInCi` is set
 * @returns whether to check
 */
const shouldCheck = ({ check, dryRun = false, unsafeCheckInCi }: LifecycleOptions): boolean =>
    unsafeCheckInCi === true ? isCI : (check ?? !dryRun);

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
        check: shouldCheck(loadedOptions),
        unsafeCheckInCi: loadedOptions.unsafeCheckInCi ?? false,
        dryRun: loadedOptions.dryRun ?? false,
        allowUnusedBindings: loadedOptions.allowUnusedBindings ?? false,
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
