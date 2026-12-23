import type { ExecutorContext } from '@nx/devkit';
import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { syncTargets } from '#internal/lib/sync.js';

/**
 * Where the plugin options are, and whether to only check them.
 */
export interface TargetsExecutorOptions {
    /**
     * Path of the file holding the plugin options, relative to the workspace root.
     */
    readonly config: string;
    /**
     * Write nothing, and fail when a file is out of date. Files are only written with `false`, or outside of CI with
     * `unsafeCheckInCi`.
     *
     * @default true
     */
    readonly check?: boolean;
    /**
     * `check` in CI (`CI` set to anything but `false` or `0`) and write anywhere else, so what the target does depends on
     * where it runs. An executor's options can't depend on the environment, so this is how one target does both.
     *
     * @default false
     */
    readonly unsafeCheckInCi?: boolean;
}

/**
 * Whether the environment is CI, as `CI` says.
 *
 * @param ci - value of `CI`
 * @returns whether to check rather than write
 */
const isCi = (ci: string | undefined): boolean => !['', '0', 'false', undefined].includes(ci);

/**
 * Whether to check rather than write. Only an explicit `check: false` writes, unless `unsafeCheckInCi` leaves it to where
 * this runs.
 *
 * @param options - the executor's options
 * @returns whether to check
 * @throws {TypeError} if both `check` and `unsafeCheckInCi` are given
 */
const shouldCheck = ({ check, unsafeCheckInCi }: TargetsExecutorOptions): boolean => {
    if (unsafeCheckInCi === true) {
        if (check !== undefined) {
            throw new TypeError(
                '`unsafeCheckInCi` does not apply with `check`, which already says whether to check'
            );
        }
        // eslint-disable-next-line n/no-process-env -- CI is told by the environment
        return isCi(process.env.CI);
    }
    return check ?? true;
};

/**
 * Nx executor checking the plugin's named inputs and target defaults in `nx.json`, and the targets each project gets in
 * its `project.json`, against the options in a file. With `check: false` it writes them.
 *
 * @param options - where the plugin options are, and whether to only check
 * @param context - Nx executor context
 * @returns success, as failures reject
 * @rejects {Error} when the options are invalid, `check` and `unsafeCheckInCi` are both given, or a file is out of date
 *   with `check` (the default)
 */
const targetsExecutor = async (
    options: TargetsExecutorOptions,
    context: Pick<ExecutorContext, 'projectsConfigurations' | 'root'>
): Promise<{ success: boolean }> => {
    const isChecking = shouldCheck(options);
    const config = Path.join(context.root, options.config);
    const written = await syncTargets({
        root: context.root,
        projects: Object.entries(context.projectsConfigurations.projects).map(
            ([name, { root }]) => ({ name, root })
        ),
        options: JSON.parse(await readFile(config, 'utf8')),
        optionsSource: options.config,
        check: isChecking,
    });
    for (const path of written) {
        // eslint-disable-next-line no-console -- Reported to the terminal the executor runs in
        console.info(`Updated ${Path.relative(context.root, path)}`);
    }
    return { success: true };
};
export default targetsExecutor;
