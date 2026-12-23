import type { NxJson, ProjectJson } from '#schemas';
import type { NormalizedOptions } from './normalizer.js';
import type { LifecyclePlan } from './processor.js';
import type { LifecycleOptionsOrConfig } from './schema.js';
import type { NxContext } from './types.js';
import { readFile, writeFile } from 'node:fs/promises';
import { deepEqual } from 'fast-equals';
import { formatFiles } from 'format-file';
import { getErrorMessage, hasCode } from 'unknown-error';
import { assertNxJson, assertProjectJson } from '#schemas';
import { NOOP_EXECUTOR } from './constants.js';
import {
    noProjectJsonMessage,
    NxLifecycleCheckError,
    NxLifecycleError,
    replacedByScriptRemedy,
} from './errors.js';
import { normalizeOptions } from './normalizer.js';
import { planLifecycle, processNxAndProjectJsons } from './processor.js';
import { findUndefinedDependencies, findUnusedBindings } from './typos.js';

interface LoadedJsonConfig<T> {
    name: string;
    path: string;
    data: T;
}
interface ProcessedJsonConfig<T> extends LoadedJsonConfig<T> {
    processed: T;
}

const loadJsonConfigs = async ({
    nxJsonPath,
    packageJsonPaths,
}: NormalizedOptions): Promise<{
    nxJson: LoadedJsonConfig<NxJson>;
    projectJsons: LoadedJsonConfig<ProjectJson>[];
}> => {
    const [rawNxJson, ...rawProjectJsons] = await Promise.all([
        readFile(nxJsonPath, 'utf8'),
        ...packageJsonPaths.map(async ({ name, path }) => {
            try {
                return { name, path, rawData: await readFile(path, 'utf8') };
            } catch (err) {
                // Projects inferred from other files (e.g. only a package.json) get no lifecycle targets, see
                // `assertProjectJsons`
                if (hasCode(err, 'ENOENT')) {
                    return null;
                }
                throw new NxLifecycleError(
                    `${path} is not a readable file: ${getErrorMessage(err)}`,
                    {
                        cause: err,
                    }
                );
            }
        }),
    ]);

    let parsedNxJson: unknown;
    try {
        parsedNxJson = JSON.parse(rawNxJson);
        assertNxJson(parsedNxJson);
    } catch (err) {
        throw new NxLifecycleError(`Failed to parse nx.json: ${getErrorMessage(err)}`, {
            cause: err,
        });
    }

    return {
        nxJson: {
            name: 'nx.json',
            path: nxJsonPath,
            data: parsedNxJson,
        },
        projectJsons: rawProjectJsons
            .filter(rawProjectJson => rawProjectJson !== null)
            .map(({ name, path, rawData }) => {
                let data: unknown;
                try {
                    data = JSON.parse(rawData);
                    assertProjectJson(data);
                } catch (err) {
                    throw new NxLifecycleError(`Failed to parse ${path}: ${getErrorMessage(err)}`, {
                        cause: err,
                    });
                }

                return {
                    name,
                    path,
                    data,
                };
            }),
    };
};

/**
 * Refuses a stage whose target in a project comes from elsewhere, such as a `package.json` script. Nx keeps that one over
 * the stage's, so nothing bound to the stage would run there.
 *
 * @param plan - lifecycle targets
 * @param context - every project, with the targets Nx finds
 * @param withProjectJson - names of the projects that get lifecycle targets
 * @throws {NxLifecycleError} naming each such target and its project
 */
const assertNotReplaced = (
    { lifecycleTargets }: LifecyclePlan,
    { projects }: NxContext,
    withProjectJson: ReadonlySet<string>
): void => {
    const replaced = projects
        .filter(({ name }) => withProjectJson.has(name))
        .flatMap(({ name, targets = {} }) =>
            lifecycleTargets
                .keys()
                .filter(target => (targets[target]?.executor ?? NOOP_EXECUTOR) !== NOOP_EXECUTOR)
                .map(
                    target =>
                        `${name} has a target of its own named ${target}, such as a package.json script, which Nx runs instead of the stage. ${replacedByScriptRemedy}`
                )
                .toArray()
        );
    if (replaced.length > 0) {
        throw new NxLifecycleError(replaced.join('\n'));
    }
};

/**
 * Refuses a project that has a bound target, but no `project.json` to write the stages to, such as one with only a
 * `package.json`. A stage would pass without running the target there.
 *
 * @param plan - bindings
 * @param context - every project, with the targets Nx finds
 * @param withProjectJson - names of the projects that get lifecycle targets
 * @throws {NxLifecycleError} naming each such target and its project
 */
const assertProjectJsons = (
    { boundTargets }: LifecyclePlan,
    { projects }: NxContext,
    withProjectJson: ReadonlySet<string>
): void => {
    const unwired = projects
        .filter(({ name }) => !withProjectJson.has(name))
        .flatMap(({ name, targets = {} }) =>
            boundTargets
                .entries()
                .filter(([targetName]) => Object.hasOwn(targets, targetName))
                .map(
                    ([targetName, hook]) =>
                        `${name}: ${noProjectJsonMessage(targetName, hook.name)}`
                )
                .toArray()
        );
    if (unwired.length > 0) {
        throw new NxLifecycleError(unwired.join('\n'));
    }
};

/**
 * Refuses names that no project has a target for, which Nx would run nothing for: one that a stage depends on, and a
 * bound target.
 *
 * @param plan - lifecycle targets and bindings
 * @param context - every project, with the targets Nx finds
 * @param options - which to refuse
 * @param options.allowUnusedBindings - accept a bound target no project has
 * @throws {NxLifecycleError} naming each of them
 */
const assertDefined = (
    plan: LifecyclePlan,
    { projects }: NxContext,
    { allowUnusedBindings }: Pick<NormalizedOptions, 'allowUnusedBindings'>
): void => {
    const targetNames = new Set(projects.flatMap(({ targets = {} }) => Object.keys(targets)));
    const errors = [
        ...findUndefinedDependencies(plan, targetNames),
        ...(allowUnusedBindings ? [] : findUnusedBindings(plan, targetNames)),
    ];
    if (errors.length > 0) {
        throw new NxLifecycleError(errors.join('\n'));
    }
};

const saveJsonConfigs = async ({
    jsons,
    options,
}: {
    jsons: ProcessedJsonConfig<unknown>[];
    options: NormalizedOptions;
}): Promise<void> => {
    const filesToUpdate: {
        path: string;
        processed: unknown;
    }[] = [];

    for (const { path, data, processed } of jsons) {
        if (!deepEqual(data, processed)) {
            filesToUpdate.push({
                path,
                processed,
            });
        }
    }
    if (options.check && filesToUpdate.length > 0) {
        throw new NxLifecycleCheckError(
            filesToUpdate.map(({ path }) => path),
            options.unsafeCheckInCi
                ? 'To update them, run the same target outside of CI'
                : 'To update them, run the same target with --no-check'
        );
    }

    for (const { path } of filesToUpdate) {
        // eslint-disable-next-line no-console -- Reported to the terminal the lifecycle command runs in
        console.info(`Updating ${path}`);
    }
    if (options.dryRun) {
        return;
    }

    await Promise.all(
        filesToUpdate.map(async ({ path, processed }) =>
            writeFile(path, JSON.stringify(processed), 'utf8')
        )
    );
    await formatFiles(
        filesToUpdate.map(file => file.path),
        { cwd: options.workspaceRoot }
    );
};

/**
 * Main logic for lifecycle file management.
 *
 * Loads the `nx.json` + `project.json`s for all projects,
 * calculates the new targets and dependencies,
 * and fails if any file is out of date, or with `check: false` writes them.
 *
 * @param options - options provided directly, or where to load them from
 * @param context - workspace root and projects
 * @rejects {NxLifecycleError} for a problem in the config or the workspace's files, or files out of date with `check`
 */
export const lifecycleInternal = async (
    options: LifecycleOptionsOrConfig,
    context: NxContext
): Promise<void> => {
    const normalized = await normalizeOptions(options, context);

    const { nxJson, projectJsons } = await loadJsonConfigs(normalized);

    let processed: ReturnType<typeof processNxAndProjectJsons>;
    try {
        processed = processNxAndProjectJsons({
            nxJson: nxJson.data,
            projectJsons: projectJsons.map(({ name, data }) => ({ name, projectJson: data })),
            options: normalized,
        });
    } catch (err) {
        // Only stages and bindings that can't work together, or a lifecycle target clashing with one of the user's
        throw new NxLifecycleError(getErrorMessage(err), { cause: err });
    }
    const { processedNxJson, processedProjectJsons } = processed;

    const plan = planLifecycle(normalized);
    const withProjectJson = new Set(projectJsons.map(({ name }) => name));
    assertProjectJsons(plan, context, withProjectJson);
    assertNotReplaced(plan, context, withProjectJson);
    assertDefined(plan, context, normalized);

    await saveJsonConfigs({
        jsons: [
            {
                ...nxJson,
                processed: processedNxJson,
            },
            ...projectJsons.map((projectJson, i) => ({
                ...projectJson,
                processed: processedProjectJsons[i]!,
            })),
        ],
        options: normalized,
    });
};
