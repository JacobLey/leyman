import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import Path from 'node:path';
import { promisify } from 'node:util';
import { TurboLifecycleError } from './errors.js';
import { turboLsValidator } from './schema.js';

const execFileAsync = promisify(execFile);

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
 * The workspace's own `turbo` bin, resolved from the root like any dependency of the root `package.json`,
 * so the packages come from the same Turborepo version that runs the tasks.
 *
 * @param root - workspace root
 * @returns absolute path to the bin script
 * @rejects {TurboLifecycleError} if `turbo` isn't installed in the root
 */
const resolveTurboBin = async (root: string): Promise<string> => {
    let packageJsonPath: string;
    try {
        packageJsonPath = createRequire(Path.join(root, 'package.json')).resolve(
            'turbo/package.json'
        );
    } catch (err) {
        throw new TurboLifecycleError(
            `turbo is not installed in ${root}. Add it to the devDependencies of the workspace root`,
            { cause: err }
        );
    }
    const { bin } = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
        bin: Record<string, string>;
    };
    return Path.join(Path.dirname(packageJsonPath), bin.turbo!);
};

/**
 * Lists the workspace's packages with `turbo ls`, so they are the ones Turborepo runs tasks in,
 * whatever package manager and workspace globs the repository uses.
 * Runs `turbo` with the current Node.js rather than from `PATH`, so it is the workspace's version.
 *
 * @param root - workspace root
 * @returns packages, in the order Turborepo lists them
 * @rejects {TurboLifecycleError} if `turbo` isn't installed or `turbo ls` fails
 */
export const listPackages = async (root: string): Promise<WorkspacePackage[]> => {
    const turboBin = await resolveTurboBin(root);
    let stdout: string;
    try {
        // The JSON is on stdout. Turborepo prints its version banner and any warnings on stderr
        ({ stdout } = await execFileAsync(process.execPath, [turboBin, 'ls', '--output=json'], {
            cwd: root,
        }));
    } catch (err) {
        const { stderr } = err as { stderr: string };
        throw new TurboLifecycleError(`turbo ls failed in ${root}:\n${stderr.trim()}`, {
            cause: err,
        });
    }
    const output: unknown = JSON.parse(stdout);
    turboLsValidator.assert(output);
    return output.packages.items.map(({ name, path }) => ({ name, path }));
};
