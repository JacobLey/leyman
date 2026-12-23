import { realpath, stat } from 'node:fs/promises';
import Path from 'node:path';
import { TrustedTscError } from './error.js';

/**
 * `tsc`'s arguments, read as `tsc` reads them.
 */
export interface TscArgs {
    /**
     * Real path of the project's tsconfig.
     */
    readonly configFile: string;
    /**
     * The other arguments, none of which chooses a project.
     */
    readonly rest: readonly string[];
    readonly isWatch: boolean;
}

/**
 * Name of the option an argument is, as `tsc` reads it: after one dash or two, in any case.
 *
 * @param arg - an argument
 * @returns name in lower case, or `null` if it isn't an option
 */
const optionName = (arg: string): string | null =>
    /^--?(?<name>[^=]*)/v.exec(arg)?.groups?.name?.toLowerCase() ?? null;

/**
 * Find the project's tsconfig in `tsc`'s arguments.
 *
 * What `tsc` could read another way is refused, rather than guessed, as `tsc` would then run another tsconfig than the
 * one checked.
 *
 * @param args - `tsc`'s arguments
 * @param cwd - working directory
 * @returns the tsconfig, and the other arguments
 * @rejects {TrustedTscError} for arguments it won't pass on, or if there is no tsconfig
 */
export const readArgs = async (args: readonly string[], cwd: string): Promise<TscArgs> => {
    const rest: string[] = [];
    let project: string | null = null;
    let isWatch = false;
    for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (arg.startsWith('@')) {
            throw new TrustedTscError(
                `${arg} is a file of more arguments, which isn't supported: pass them directly.`
            );
        }
        const option = optionName(arg);
        if (option === 'runexternalcode') {
            throw new TrustedTscError(
                'Pass trusted content mappers in package.json, not --runExternalCode.'
            );
        }
        if (option === 'b' || option === 'build') {
            throw new TrustedTscError(
                "--build isn't supported: run each project with -p, in dependency order."
            );
        }
        if (option !== 'p' && option !== 'project') {
            isWatch ||= option === 'w' || option === 'watch';
            rest.push(arg);
            continue;
        }
        if (project !== null) {
            throw new TrustedTscError('Pass one project: -p is there twice.');
        }
        index++;
        const value = args[index];
        // `tsc` reads `null` as no project
        if (value === undefined || value === '' || value === 'null' || arg.includes('=')) {
            throw new TrustedTscError(`${arg} needs a path.`);
        }
        project = value;
    }
    const path = Path.resolve(cwd, project ?? '.');
    try {
        const stats = await stat(path);
        return {
            configFile: await realpath(
                stats.isDirectory() ? Path.join(path, 'tsconfig.json') : path
            ),
            isWatch,
            rest,
        };
    } catch {
        throw new TrustedTscError(`There is no tsconfig at ${path}.`);
    }
};
