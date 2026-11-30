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
