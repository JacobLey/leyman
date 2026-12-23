import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { turboLsValidator } from './schema.js';
import { runTurboJson } from './turbo.js';

/**
 * A package of the workspace, as Turborepo finds it.
 */
export interface WorkspacePackage {
    readonly name: string;
    /**
     * Directory relative to the workspace root.
     */
    readonly path: string;
}

/**
 * Lists the workspace's packages with `turbo ls`, so they are the ones Turborepo runs tasks in,
 * whatever package manager and workspace globs the repository uses.
 *
 * @param root - workspace root
 * @returns packages, in the order Turborepo lists them
 * @rejects {Error} a `TurboLifecycleError` if `turbo` isn't installed, or `turbo ls` fails or prints unexpected output
 */
export const listPackages = async (root: string): Promise<WorkspacePackage[]> => {
    const output = await runTurboJson(root, ['ls', '--output=json'], turboLsValidator);
    return output.packages.items.map(({ name, path }) => ({ name, path }));
};

/**
 * Lists the scripts of the workspace's packages, the root's included, which are the tasks Turborepo can run.
 *
 * @param root - workspace root
 * @param packages - from {@link listPackages}
 * @returns every script name
 */
export const listScripts = async (
    root: string,
    packages: readonly WorkspacePackage[]
): Promise<Set<string>> => {
    const scripts = await Promise.all(
        ['.', ...packages.map(({ path }) => path)].map(async path => {
            // Turborepo has just read each one, so it is there and valid
            const packageJson = JSON.parse(
                await readFile(Path.join(root, path, 'package.json'), 'utf8')
            ) as { scripts?: Record<string, string> };
            return Object.keys(packageJson.scripts ?? {});
        })
    );
    return new Set(scripts.flat());
};
