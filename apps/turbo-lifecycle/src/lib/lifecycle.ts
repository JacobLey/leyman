import type { FormatFileError } from 'format-file';
import type { WorkspacePackage } from './packages.js';
import type { LifecycleConfig } from './schema.js';
import type { TurboConfigFile, TurboPlan } from './turbo-json.js';
import { readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { formatFile } from 'format-file';
import { planLifecycle, validateStaleDependencies } from 'lifecycle-planner';
import { parseCwd } from 'parse-cwd';
import { hasCode } from 'unknown-error';
import { TurboLifecycleError } from './errors.js';
import { listPackages, listScripts } from './packages.js';
import { lifecycleConfigValidator } from './schema.js';
import {
    findStaleTasks,
    parseTurboJson,
    processPackageTurboJson,
    processRootTurboJson,
    turboDependencyFormat,
    validateTaskDependencies,
    validateTurboNames,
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
 * @rejects {TurboLifecycleError} if the file exists but can't be read, e.g. it is a directory
 */
const readOptionalFile = async (path: string): Promise<string | null> => {
    try {
        return await readFile(path, 'utf8');
    } catch (err) {
        if (hasCode(err, 'ENOENT')) {
            return null;
        }
        throw new TurboLifecycleError(
            `${path} is not a readable file (${(err as { code: string }).code}). Replace it with one`,
            { cause: err }
        );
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
 * @throws {TurboLifecycleError} if the stages or bindings can't work together, or a name has Turborepo syntax
 */
const plan = (config: LifecycleConfig, file: string): TurboPlan => {
    validateTurboNames(config, file);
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
 * The workspace's lifecycle config, as read and planned.
 */
export interface LoadedLifecycle {
    /**
     * Workspace root, as an absolute path.
     */
    readonly root: string;
    /**
     * Config file relative to the root, for messages.
     */
    readonly configFile: string;
    readonly config: LifecycleConfig;
    readonly plan: TurboPlan;
}

/**
 * Reads and plans `lifecycle.json`.
 *
 * @param options - required
 * @param options.cwd - workspace root
 * @param options.configFile - config file, relative to `cwd`
 * @returns the config and its plan
 * @rejects {TurboLifecycleError} if the config is missing or invalid
 */
export const loadLifecycle = async ({
    cwd,
    configFile,
}: Pick<LifecycleOptions, 'configFile' | 'cwd'>): Promise<LoadedLifecycle> => {
    let root: string;
    try {
        root = await parseCwd(cwd);
    } catch (err) {
        throw new TurboLifecycleError(
            `${(err as Error).message}. Pass the workspace root, where turbo.json is, with --cwd`,
            { cause: err }
        );
    }
    const configPath = Path.resolve(root, configFile);
    const relativePath = Path.relative(root, configPath);
    const config = await loadConfig(configPath, relativePath);
    return { root, config, configFile: relativePath, plan: plan(config, relativePath) };
};

/**
 * A `turbo.json` and its content once the lifecycle is written.
 */
interface ProcessedFile {
    readonly file: string;
    readonly path: string;
    /**
     * Content as read.
     */
    readonly text: string;
    readonly processed: string;
}

/**
 * Finds the workspace's packages, and the `turbo.json` files that writing the lifecycle would change.
 *
 * @param loaded - config and plan
 * @returns packages, as `turbo ls` lists them, and the files out of date
 * @rejects {TurboLifecycleError} for a problem in the workspace's files
 */
export const findOutdatedFiles = async ({
    root,
    configFile,
    config,
    plan: lifecyclePlan,
}: LoadedLifecycle): Promise<{
    packages: WorkspacePackage[];
    outdated: ProcessedFile[];
}> => {
    const rootConfig = await readTurboConfig(root, '.');
    if (!rootConfig) {
        throw new TurboLifecycleError(
            `No turbo.json in ${root}. Run turbo-lifecycle in the root of a Turborepo workspace, or pass it with --cwd`
        );
    }
    if (rootConfig.extends) {
        throw new TurboLifecycleError(
            `${rootConfig.path} has "extends", so it is a package's config. Run turbo-lifecycle in the root of the Turborepo workspace, or pass it with --cwd`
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
            `${(err as Error).message}. Depend on a stage that ${configFile} still has`,
            { cause: err }
        );
    }

    const packages = await listPackages(root);
    const packageFiles = await Promise.all(
        packages
            // A workspace can list its root as a package (`.` in `pnpm-workspace.yaml`), which `turbo ls` lists
            // with the path `""`. Its `turbo.json` is the root's, already processed as the root.
            .filter(({ path }) => Path.resolve(root, path) !== root)
            .map(async ({ path }) => readTurboConfig(root, path))
    );

    const packageConfigs = packageFiles.filter(packageConfig => packageConfig !== null);
    validateTaskDependencies({
        packageConfigs,
        staleTasks,
        root: rootConfig,
        plan: lifecyclePlan,
    });

    const files = [
        {
            ...rootConfig,
            processed: processRootTurboJson({ root: rootConfig, plan: lifecyclePlan, staleTasks }),
        },
        ...packageConfigs.map(packageConfig => ({
            ...packageConfig,
            processed: processPackageTurboJson({
                config: packageConfig,
                plan: lifecyclePlan,
                staleTasks,
            }),
        })),
    ];
    return {
        packages,
        outdated: files.filter(({ text, processed }) => text !== processed),
    };
};

/**
 * The error for files out of date with the config, which names each one.
 *
 * @param configFile - config file, relative to the root
 * @param outdated - files out of date
 * @param command - what to run to update them
 * @returns error to throw
 */
export const outdatedFilesError = (
    configFile: string,
    outdated: readonly ProcessedFile[],
    command: string
): TurboLifecycleError =>
    new TurboLifecycleError(
        [
            `These files are out of date with ${configFile}:`,
            ...outdated.map(({ file }) => `  ${file}`),
            `To update them, run ${command}`,
        ].join('\n')
    );

/**
 * What the formatter said, without format-file's own wrapper: the error of each file Prettier failed on,
 * or Biome's diagnostics, which it prints on stderr naming the file and line.
 *
 * @param error - the formatter's failure
 * @returns message to print
 */
const formatterMessage = ({ cause }: FormatFileError): string =>
    cause instanceof AggregateError
        ? cause.errors.map(inner => (inner as Error).message).join('\n')
        : (cause as { stderr: string }).stderr.trim();

/**
 * Formats each file with the workspace's formatter, using the config found from the root.
 * One file per call, so an error names the file the formatter failed on.
 * Files are formatted in place, rather than formatting their text before writing it, so the formatter's ignore
 * settings apply.
 *
 * @param root - workspace root
 * @param files - files turbo-lifecycle just wrote
 * @rejects {TurboLifecycleError} if the formatter fails on a file
 */
const formatWritten = async (root: string, files: readonly ProcessedFile[]): Promise<void> => {
    const formatted = await Promise.allSettled(
        files.map(async ({ path }) => formatFile(path, { cwd: root }))
    );
    const failed = formatted.findIndex(({ status }) => status === 'rejected');
    if (failed === -1) {
        return;
    }
    // The only error format-file rejects with
    const reason = (formatted[failed] as PromiseRejectedResult).reason as FormatFileError;
    const formatter = reason.formatter === 'biome' ? 'Biome' : 'Prettier';
    throw new TurboLifecycleError(
        `${formatter} failed to format ${files[failed]!.file}:\n${formatterMessage(reason)}\nEvery file was restored as it was.`,
        { cause: reason }
    );
};

/**
 * Reads `lifecycle.json`, writes the lifecycle tasks into the root `turbo.json`,
 * and rewrites the `dependsOn` of tasks there and in each package's `turbo.json`.
 *
 * Every file is checked before any is written, and a failure to write or format one restores every file,
 * so an error leaves the workspace as it was.
 *
 * @param options - where the workspace is, and whether to write
 * @rejects {TurboLifecycleError} for a problem in the workspace's files, or files out of date with `check`
 */
export const runLifecycle = async (options: LifecycleOptions): Promise<void> => {
    const loaded = await loadLifecycle(options);
    const { packages, outdated } = await findOutdatedFiles(loaded);

    // Turborepo runs nothing for a task without a script, without an error, so a typo would only show as missing work
    const scripts = await listScripts(loaded.root, packages);
    for (const task of loaded.plan.boundTargets.keys()) {
        if (!scripts.has(task)) {
            // eslint-disable-next-line no-console -- Reported to the terminal the command runs in
            console.warn(`Bound task ${task} is not a script of any package. Is it a typo?`);
        }
    }

    if (options.check) {
        if (outdated.length > 0) {
            throw outdatedFilesError(loaded.configFile, outdated, 'the same command with --write');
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
    try {
        await Promise.all(
            outdated.map(async ({ path, processed }) => writeFile(path, processed, 'utf8'))
        );
        await formatWritten(loaded.root, outdated);
    } catch (err) {
        await Promise.all(outdated.map(async ({ path, text }) => writeFile(path, text, 'utf8')));
        throw err;
    }
};
