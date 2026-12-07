import type { PackWith } from './root.js';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { CheckPackagePackError } from './errors.js';

const execFileAsync = promisify(execFile);

interface PackOutput {
    filename: string;
    files: readonly { path: string }[];
}

/**
 * Packs the package as it would be published, with the package manager that publishes it, so
 * `workspace:` and `catalog:` versions are resolved as on npm.
 *
 * @param params - where the package is, where the tarball goes, and what packs it
 * @param params.cwd - the package directory
 * @param params.packDir - where to write the tarball
 * @param params.packWith - the package manager
 * @returns the tarball, and the paths of the files in it
 * @rejects {CheckPackagePackError} when the package manager can't be run, or its `pack` fails
 */
export const pack = async ({
    cwd,
    packDir,
    packWith,
}: {
    cwd: string;
    packDir: string;
    packWith: PackWith;
}): Promise<{ files: string[]; tarball: Buffer }> => {
    let stdout: string;
    try {
        ({ stdout } = await execFileAsync(
            packWith,
            ['pack', '--pack-destination', packDir, '--json'],
            {
                cwd,
            }
        ));
    } catch (error) {
        // `execFile` sets `code` (an exit code, or a string such as `ENOENT` when it can't start), and
        // `stderr`, on every error it rejects with
        const { code, stderr } = error as { code: number | string | null; stderr: string };
        const reason = typeof code === 'number' ? `exit code ${code}` : String(code);
        const detail = stderr.trim() === '' ? '' : `: ${stderr.trim()}`;
        throw new CheckPackagePackError(`${packWith} pack failed (${reason}) in ${cwd}${detail}`, {
            cause: error,
        });
    }
    // The npm CLI prints an array, one entry per package packed; pnpm prints the one package's
    const output = JSON.parse(stdout) as PackOutput | [PackOutput];
    const { filename, files } = Array.isArray(output) ? output[0] : output;
    return {
        files: files.map(file => file.path),
        tarball: await readFile(Path.resolve(packDir, filename)),
    };
};
