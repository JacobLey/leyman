import Path from 'node:path';
import { readArgs } from './args.js';
import { readMapperConfig } from './config.js';
import { TrustedTscError } from './error.js';
import { findManifest, findPackage, readGrants, readManifest } from './packages.js';

/**
 * A content mapper allowed to run.
 */
export interface TrustedMapper {
    readonly name: string;
    readonly version: string;
    /**
     * The package's directory, as TypeScript resolves it from the project.
     */
    readonly directory: string;
}

/**
 * How to run `tsc`: with `--runExternalCode` and Node's permission model when the project has content mappers,
 * unchanged otherwise.
 */
export interface TscPlan {
    /**
     * The project's tsconfig.
     */
    readonly configFile: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly mappers: readonly TrustedMapper[];
    /**
     * Whether the tsconfig may inherit content mappers. `tsc` refuses to run them, without `--runExternalCode`.
     */
    readonly mayInherit: boolean;
}

/**
 * A script `node` runs. As the first argument it leaves no room for one of Node's options before it, which could replace
 * the sandbox (`--allow-fs-read`, or a `--config-file` with permissions), or for a subcommand (`inspect`).
 */
const scriptFile = /^[^\-].*\.[cm]?js$/v;

/**
 * The only of the caller's environment variables `tsc`, and so each mapper, gets: `tsc`'s colors, and the settings of
 * Go's runtime, which `tsc` is built on. Anything else, such as a token, never reaches a mapper.
 */
const keptEnv = [
    'COLORTERM',
    'FORCE_COLOR',
    'GOGC',
    'GOMAXPROCS',
    'GOMEMLIMIT',
    'NO_COLOR',
    'TERM',
    'TMPDIR',
    'TZ',
] as const;

/**
 * The content mappers a project's nearest `package.json` trusts, in its `trustedContentMappers` field.
 *
 * @param projectDirectory - directory of the project's tsconfig
 * @returns names of the trusted packages
 * @rejects {TrustedTscError} if the field isn't an array of package names
 */
const readTrusted = async (projectDirectory: string): Promise<readonly string[]> => {
    const directory = await findManifest(projectDirectory);
    if (directory === null) {
        return [];
    }
    const { trustedContentMappers: trusted } = await readManifest(directory);
    if (trusted === undefined) {
        return [];
    }
    if (!Array.isArray(trusted) || trusted.some(name => typeof name !== 'string')) {
        throw new TrustedTscError(
            `trustedContentMappers in ${Path.join(directory, 'package.json')} must be an array of package names.`
        );
    }
    return trusted as readonly string[];
};

/**
 * Find a content mapper that is trusted, and check that the sandbox can hold it.
 *
 * @param name - `package` of its entry in `contentMappers`
 * @param projectDirectory - directory of the tsconfig that registers it, which TypeScript resolves it from
 * @returns where it is installed, and its version
 * @rejects {TrustedTscError} if it isn't installed, or isn't run as a Node script
 */
const findMapper = async (name: string, projectDirectory: string): Promise<TrustedMapper> => {
    const directory = await findPackage(projectDirectory, name);
    if (directory === null) {
        throw new TrustedTscError(`Content mapper '${name}' isn't installed.`);
    }
    const { typescript, version = '' } = await readManifest(directory);
    const exec = typescript?.contentMapper?.exec;
    if (!Array.isArray(exec) || exec[0] !== 'node') {
        throw new TrustedTscError(
            `Content mapper '${name}' isn't run by node, so it can't be sandboxed.`
        );
    }
    if (typeof exec[1] !== 'string' || !scriptFile.test(exec[1])) {
        throw new TrustedTscError(
            `Content mapper '${name}' must be run as ["node", "<script>.js"], without options for node, which could replace the sandbox.`
        );
    }
    return { name, directory, version };
};

/**
 * Check every content mapper of a project is trusted and can run in Node's permission model, and say how to run
 * `tsc` with them.
 *
 * Each mapper must be in the tsconfig's own `contentMappers`, named in the `trustedContentMappers` of the project's
 * nearest `package.json`, installed, and a script `node` runs. `tsc` is given that tsconfig, and only a few environment
 * variables, which it passes on to the mappers it starts: `PATH` has only the directory of the running `node`, and
 * `NODE_OPTIONS` the sandbox, in which the mappers may read their own packages and their dependencies.
 *
 * @param args - arguments for `tsc`
 * @param cwd - working directory, where `tsc` runs
 * @param env - environment `tsc` runs with
 * @returns `tsc`'s arguments and environment
 * @rejects {TrustedTscError} if a mapper isn't trusted or can't be sandboxed, or the project can't be read
 */
export const planTsc = async (
    args: readonly string[],
    cwd: string,
    env: Readonly<Record<string, string | undefined>>
): Promise<TscPlan> => {
    const { configFile, isWatch, rest } = await readArgs(args, cwd);
    const { mayInherit, packages } = await readMapperConfig(configFile);
    if (packages.length === 0) {
        return { args, configFile, env, mayInherit, mappers: [] };
    }
    if (isWatch) {
        throw new TrustedTscError(
            "--watch isn't supported with content mappers: tsc would run any added to the tsconfig since they were checked."
        );
    }
    const projectDirectory = Path.dirname(configFile);
    const trusted = await readTrusted(projectDirectory);
    const mappers: TrustedMapper[] = [];
    const grants = new Set<string>();
    for (const name of packages) {
        if (!trusted.includes(name)) {
            throw new TrustedTscError(
                `Content mapper '${name}' isn't trusted: add it to trustedContentMappers in the package.json of ${projectDirectory}.`
            );
        }
        const mapper = await findMapper(name, projectDirectory);
        const mapperGrants = await readGrants(mapper.directory);
        for (const grant of mapperGrants) {
            grants.add(grant);
        }
        mappers.push(mapper);
    }
    const sandbox = [
        '--permission',
        // Its databases aren't in the permission model, so it reads and writes files anywhere:
        // https://nodejs.org/docs/latest-v26.x/api/permissions.html
        '--no-experimental-sqlite',
        // By UTF-16 code unit, so the order doesn't depend on the locale
        ...[...grants]
            .toSorted((a, b) => Number(a > b) - Number(a < b))
            .map(grant => `--allow-fs-read=${JSON.stringify(grant)}`),
    ];
    return {
        configFile,
        mappers,
        mayInherit,
        // Its own project first, so no option before it takes it as a value
        args: ['--project', configFile, ...rest, '--runExternalCode'],
        env: {
            ...Object.fromEntries(
                keptEnv.filter(name => env[name] !== undefined).map(name => [name, env[name]])
            ),
            NODE_OPTIONS: sandbox.join(' '),
            PATH: Path.dirname(process.execPath),
        },
    };
};
