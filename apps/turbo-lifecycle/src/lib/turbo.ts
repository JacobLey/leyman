import type { JuniperValidator } from 'juniper-validator';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import Path from 'node:path';
import { promisify } from 'node:util';
import { TurboLifecycleError } from './errors.js';

const execFileAsync = promisify(execFile);

/**
 * The workspace's own `turbo` bin, resolved from the root like any dependency of the root `package.json`,
 * so what it reports comes from the same Turborepo version that runs the tasks.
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
 * Runs the workspace's `turbo` with the current Node.js rather than from `PATH`, so it is the workspace's version,
 * and parses the JSON it prints.
 *
 * @param root - workspace root
 * @param args - arguments, starting with the command, e.g. `['ls', '--output=json']`
 * @param validator - what the output must look like, as far as turbo-lifecycle reads it
 * @returns parsed stdout
 * @rejects {TurboLifecycleError} if `turbo` isn't installed, the command fails, or its output isn't what was expected
 */
export const runTurboJson = async <T>(
    root: string,
    args: readonly [string, ...string[]],
    validator: JuniperValidator<T>
): Promise<T> => {
    const turboBin = await resolveTurboBin(root);
    let stdout: string;
    try {
        // The JSON is on stdout. Turborepo prints its version banner and any warnings on stderr.
        // A dry run of every stage in a large workspace can be megabytes, more than the default buffer.
        ({ stdout } = await execFileAsync(process.execPath, [turboBin, ...args], {
            cwd: root,
            maxBuffer: Number.POSITIVE_INFINITY,
        }));
    } catch (err) {
        const { stderr } = err as { stderr: string };
        throw new TurboLifecycleError(`turbo ${args[0]} failed in ${root}:\n${stderr.trim()}`, {
            cause: err,
        });
    }
    const command = `turbo ${args.join(' ')}`;
    let output: unknown;
    try {
        output = JSON.parse(stdout);
    } catch (err) {
        throw new TurboLifecycleError(
            `${command} printed output that isn't JSON (${(err as Error).message}). Is turbo a supported version?`,
            { cause: err }
        );
    }
    try {
        validator.assert(output);
    } catch (err) {
        throw new TurboLifecycleError(
            `${command} printed JSON turbo-lifecycle doesn't recognize. Is turbo a supported version?\n${(err as Error).message}`,
            { cause: err }
        );
    }
    return output;
};
