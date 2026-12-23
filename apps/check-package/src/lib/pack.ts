import type { PackWith } from './root.js';
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { CheckPackagePackError } from './errors.js';

const execFileAsync = promisify(execFile);

/**
 * Packs the package as it would be published, with the package manager that publishes it, so
 * `workspace:` and `catalog:` versions are resolved as on npm.
 *
 * What the package manager prints is only used to explain a failure, as the package's own scripts (`prepack`) print
 * to the same stream.
 *
 * @param params - where the package is, where the tarball goes, and what packs it
 * @param params.cwd - the package directory
 * @param params.packDir - an empty directory to write the tarball to
 * @param params.packWith - the package manager
 * @returns the tarball
 * @rejects {CheckPackagePackError} when the package manager can't be run, or its `pack` fails or writes no tarball
 */
export const pack = async ({
    cwd,
    packDir,
    packWith,
}: {
    cwd: string;
    packDir: string;
    packWith: PackWith;
}): Promise<Uint8Array> => {
    try {
        await execFileAsync(packWith, ['pack', '--pack-destination', packDir], {
            cwd,
            // Scripts print as much as they like
            maxBuffer: Number.POSITIVE_INFINITY,
        });
    } catch (error) {
        // `execFile` sets `code` (an exit code, or a string such as `ENOENT` when it can't start), `stdout` and
        // `stderr` on every error it rejects with
        const { code, stderr, stdout } = error as {
            code: number | string | null;
            stderr: string;
            stdout: string;
        };
        const reason = typeof code === 'number' ? `exit code ${code}` : String(code);
        // A build's own errors are often on stdout, as those of `tsc` are
        const printed = [stdout, stderr].map(text => text.trim()).filter(text => text !== '');
        const detail = printed.length === 0 ? '' : `: ${printed.join('\n')}`;
        throw new CheckPackagePackError(`${packWith} pack failed (${reason}) in ${cwd}${detail}`, {
            cause: error,
        });
    }
    const [tarball] = await readdir(packDir);
    if (tarball === undefined) {
        throw new CheckPackagePackError(`${packWith} pack wrote no tarball in ${cwd}`);
    }
    return new Uint8Array(await readFile(Path.join(packDir, tarball)));
};
