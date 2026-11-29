import type { LifecycleConfig } from './schema.js';
import type { TurboConfigFile, TurboPlan } from './turbo-json.js';
import { readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { formatFiles } from 'format-file';
import { planLifecycle, validateStaleDependencies } from 'lifecycle-planner';
import { parseCwd } from 'parse-cwd';
import { hasCode } from 'unknown-error';
import { TurboLifecycleError } from './errors.js';
import { listPackages } from './packages.js';
import { lifecycleConfigValidator } from './schema.js';
import {
    findStaleTasks,
    parseTurboJson,
    processPackageTurboJson,
    processRootTurboJson,
    turboDependencyFormat,
} from './turbo-json.js';

export interface LifecycleOptions {
    /**
     * Workspace root, where `turbo.json` is.
     */
    readonly cwd: string;
    /**
     * Config file with `stages` and `bindings`, relative to `cwd`.
     */
    readonly configFile: string;
    /**
     * Write nothing, and fail if a file is out of date.
     */
    readonly check: boolean;
    /**
     * Write nothing.
     */
    readonly dryRun: boolean;
}

/**
 * Reads a file that may not exist.
 *
 * @param path - absolute path
 * @returns file content, or `null` if there is no file
 * @rejects {Error} if the file exists but can't be read, e.g. it is a directory
 */
const readOptionalFile = async (path: string): Promise<string | null> => {
    try {
        return await readFile(path, 'utf8');
    } catch (err) {
        if (hasCode(err, 'ENOENT')) {
            return null;
        }
        throw err;
    }
};

/**
 * Reads and validates `lifecycle.json`.
 *
 * @param path - absolute path to the config file
 * @param file - its name relative to the workspace root, for messages
 * @returns stages and bindings
 * @rejects {TurboLifecycleError} if the file is missing or invalid
 */
const loadConfig = async (path: string, file: string): Promise<LifecycleConfig> => {
    const text = await readOptionalFile(path);
    if (text === null) {
        throw new TurboLifecycleError(
            `${file} not found. Create it with your stages and bindings, or pass its path with --config-file`
        );
    }
    let data: unknown;
    try {
        data = JSON.parse(text);
        lifecycleConfigValidator.assert(data);
    } catch (err) {
        throw new TurboLifecycleError(
            `${file} is not a valid lifecycle config: ${(err as Error).message}`,
            {
                cause: err,
            }
        );
    }
    return data;
};

/**
 * Plans the lifecycle, naming the config file in an error.
 *
 * @param config - stages and bindings
 * @param file - config file, for messages
 * @returns lifecycle plan
 * @throws {TurboLifecycleError} if the stages or bindings can't work together
 */
const plan = (config: LifecycleConfig, file: string): TurboPlan => {
    try {
        return planLifecycle(config, turboDependencyFormat);
    } catch (err) {
        throw new TurboLifecycleError(`Invalid ${file}: ${(err as Error).message}`, { cause: err });
    }
};

/**
 * Reads the Turborepo config of a directory, which is `turbo.json` or `turbo.jsonc`.
 *
 * @param root - workspace root
 * @param directory - directory relative to the root
 * @returns the parsed file, or `null` if there is none
 * @rejects {TurboLifecycleError} if both files exist, or the file is invalid
 */
const readTurboConfig = async (
    root: string,
    directory: string
): Promise<(TurboConfigFile & { path: string }) | null> => {
    const candidates = await Promise.all(
        ['turbo.json', 'turbo.jsonc'].map(async name => {
            const file = Path.join(directory, name);
            const path = Path.join(root, file);
            return { file, path, text: await readOptionalFile(path) };
        })
    );
    const [first, second] = candidates.filter(({ text }) => text !== null);
    if (second) {
        throw new TurboLifecycleError(
            `Found both turbo.json and turbo.jsonc in ${Path.join(root, directory)}. Remove one of them`
        );
    }
    return first ? { ...parseTurboJson(first.file, first.text!), path: first.path } : null;
};

/**
 * Reads `lifecycle.json`, writes the lifecycle tasks into the root `turbo.json`,
 * and rewrites the `dependsOn` of tasks there and in each package's `turbo.json`.
 *
 * Every file is checked before any is written, so an error leaves the workspace as it was.
 *
 * @param options - where the workspace is, and whether to write
 * @rejects {TurboLifecycleError} for a problem in the workspace's files, or files out of date with `check`
 */
export const runLifecycle = async (options: LifecycleOptions): Promise<void> => {
    const root = await parseCwd(options.cwd);
    const configPath = Path.resolve(root, options.configFile);
    const config = await loadConfig(configPath, Path.relative(root, configPath));
    const lifecyclePlan = plan(config, Path.relative(root, configPath));

    const rootConfig = await readTurboConfig(root, '.');
    if (!rootConfig) {
        throw new TurboLifecycleError(
            `No turbo.json in ${root}. Run turbo-lifecycle in the root of a Turborepo workspace, or pass it with --cwd`
        );
    }
    const staleTasks = findStaleTasks(rootConfig, lifecyclePlan);
    try {
        validateStaleDependencies(
            { stages: config.stages, staleTargets: staleTasks, configFile: rootConfig.file },
            turboDependencyFormat
        );
    } catch (err) {
        throw new TurboLifecycleError(
            `${(err as Error).message}. Depend on a stage that ${Path.relative(root, configPath)} still has`,
            { cause: err }
        );
    }

    const packages = await listPackages(root);
    const packageConfigs = await Promise.all(
        packages.map(async ({ path }) => readTurboConfig(root, path))
    );

    const files = [
        {
            ...rootConfig,
            processed: processRootTurboJson({ root: rootConfig, plan: lifecyclePlan, staleTasks }),
        },
        ...packageConfigs
            .filter(packageConfig => packageConfig !== null)
            .map(packageConfig => ({
                ...packageConfig,
                processed: processPackageTurboJson({
                    config: packageConfig,
                    plan: lifecyclePlan,
                    staleTasks,
                }),
            })),
    ];
    const outdated = files.filter(({ text, processed }) => text !== processed);

    if (options.check) {
        if (outdated.length > 0) {
            throw new TurboLifecycleError(
                [
                    `These files are out of date with ${Path.relative(root, configPath)}. Run turbo-lifecycle to update them:`,
                    ...outdated.map(({ file }) => `  ${file}`),
                ].join('\n')
            );
        }
        return;
    }

    for (const { file } of outdated) {
        // eslint-disable-next-line no-console -- Reported to the terminal the command runs in
        console.info(options.dryRun ? `Would update ${file}` : `Updating ${file}`);
    }
    if (options.dryRun) {
        return;
    }
    await Promise.all(
        outdated.map(async ({ path, processed }) => writeFile(path, processed, 'utf8'))
    );
    await formatFiles(outdated.map(({ path }) => path));
};
