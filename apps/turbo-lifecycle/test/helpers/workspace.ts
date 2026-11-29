import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import Os from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const packageRoot = Path.join(import.meta.dirname, '../..');
const turboRoot = Path.dirname(createRequire(import.meta.url).resolve('turbo/package.json'));
const turboBin = Path.join(turboRoot, 'bin/turbo');

/**
 * Turborepo runs each package's script with `pnpm run <script>`, the package manager in `packageManager`.
 * A real pnpm resolves the pinned version from the registry and records it in a lockfile it writes on the first run,
 * which needs the network and changes every task's hash.
 * This stand-in on `PATH` runs the script directly, so the workspace needs no install and no network.
 */
const PNPM_STAND_IN = `#!/usr/bin/env node
const { execSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const [command, script] = process.argv.slice(2);
if (command !== 'run') {
    console.error('Unexpected pnpm command: ' + process.argv.slice(2).join(' '));
    process.exit(1);
}
const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
execSync(scripts[script], { stdio: 'inherit' });
`;

export const stages = {
    check: { hooks: ['lint'] },
    build: { dependsOn: ['^build'], hooks: ['pre', 'run'] },
    test: { dependsOn: ['build'], hooks: ['run'] },
    verify: { dependsOn: ['check', 'test'] },
};

export const bindings = {
    lint: 'check:lint',
    codegen: 'build:pre',
    compile: 'build:run',
    unit: 'test:run',
};

/**
 * A script that appends `<package>:<task>` to the workspace's `log.txt`, so a test can read the order tasks ran in.
 *
 * @param name - name of the package that runs it
 * @param task - script it runs as
 * @returns the command line
 */
const logScript = (name: string, task: string): string =>
    String.raw`node -e "require('node:fs').appendFileSync('../../log.txt', '${name}:${task}\n')"`;

const writeJson = async (path: string, data: unknown): Promise<void> => {
    await mkdir(Path.dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
};

export interface Workspace {
    readonly root: string;
    /**
     * Reads a file relative to the root.
     */
    readonly read: (file: string) => Promise<string>;
    /**
     * Writes a file relative to the root: JSON for anything but a string.
     */
    readonly write: (file: string, content: unknown) => Promise<void>;
    /**
     * Runs the workspace's turbo, and resolves with its stdout.
     */
    readonly turbo: (args: readonly string[]) => Promise<string>;
    /**
     * Runs the turbo-lifecycle CLI.
     */
    readonly lifecycle: (
        args?: readonly string[],
        options?: {
            /**
             * Run as CI (default false)
             */
            readonly ci?: boolean;
            /**
             * Directory to run in, relative to the root (default the root)
             */
            readonly cwd?: string;
        }
    ) => Promise<{ stdout: string; stderr: string }>;
    readonly remove: () => Promise<void>;
}

/**
 * A Turborepo workspace in a temporary directory: packages `a` and `b` (which depends on `a`),
 * each with scripts `lint`, `codegen`, `compile` and `unit` that log their run,
 * a root `turbo.json` declaring those tasks, and a `lifecycle.json` binding them.
 *
 * Turborepo needs no install: `turbo` is linked into `node_modules`, as an install would,
 * it reads the packages from `pnpm-workspace.yaml` without a lockfile, and scripts run through a stand-in for pnpm.
 * Its cache is kept inside the directory.
 *
 * @returns its root, and helpers to read, write and run in it
 */
export const createWorkspace = async (): Promise<Workspace> => {
    const root = await mkdtemp(Path.join(Os.tmpdir(), 'turbo-lifecycle-'));
    const read = async (file: string): Promise<string> => readFile(Path.join(root, file), 'utf8');
    const write = async (file: string, content: unknown): Promise<void> => {
        const path = Path.join(root, file);
        if (typeof content === 'string') {
            await mkdir(Path.dirname(path), { recursive: true });
            await writeFile(path, content);
        } else {
            await writeJson(path, content);
        }
    };

    const tasks = ['lint', 'codegen', 'compile', 'unit'];
    await Promise.all([
        write('package.json', { name: 'workspace', private: true, packageManager: 'pnpm@10.0.0' }),
        write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n'),
        write('.gitignore', '.turbo\nlog.txt\nnode_modules\n'),
        write('packages/a/package.json', {
            name: 'a',
            scripts: Object.fromEntries(tasks.map(task => [task, logScript('a', task)])),
        }),
        write('packages/b/package.json', {
            name: 'b',
            dependencies: { a: 'workspace:*' },
            scripts: Object.fromEntries(tasks.map(task => [task, logScript('b', task)])),
        }),
        write(
            'turbo.json',
            [
                '{',
                '  "$schema": "https://turborepo.dev/schema.json",',
                '  "tasks": {',
                '    // Runs the linters',
                '    "lint": {},',
                '    "codegen": { "outputs": [] },',
                '    "compile": { "outputs": [] },',
                '    "unit": {}',
                '  }',
                '}',
                '',
            ].join('\n')
        ),
        write('lifecycle.json', { stages, bindings }),
        write('bin/pnpm', PNPM_STAND_IN),
        mkdir(Path.join(root, 'node_modules')),
    ]);
    await symlink(turboRoot, Path.join(root, 'node_modules/turbo'));
    await chmod(Path.join(root, 'bin/pnpm'), 0o755);
    await execFileAsync('git', ['init', '--quiet'], { cwd: root });

    const env = {
        // Plain output to assert on, whatever the outer run asks for
        ...Object.fromEntries(
            // eslint-disable-next-line n/no-process-env -- Keeps PATH and the rest of the environment for the subprocess
            Object.entries(process.env).filter(([key]) => key !== 'FORCE_COLOR')
        ),
        // eslint-disable-next-line n/no-process-env -- The stand-in for pnpm comes first
        PATH: `${Path.join(root, 'bin')}${Path.delimiter}${process.env.PATH ?? ''}`,
        NO_COLOR: '1',
        TURBO_TELEMETRY_DISABLED: '1',
        TURBO_CACHE_DIR: Path.join(root, '.turbo/cache'),
        // `CI=false` overrides any other CI detection
        CI: 'false',
    };

    return {
        root,
        read,
        write,
        turbo: async args => {
            const { stdout } = await execFileAsync(process.execPath, [turboBin, ...args], {
                cwd: root,
                env,
            });
            return stdout;
        },
        lifecycle: async (args = [], { ci = false, cwd = '.' } = {}) =>
            execFileAsync(process.execPath, [Path.join(packageRoot, 'bin.mjs'), ...args], {
                cwd: Path.join(root, cwd),
                env: { ...env, CI: String(ci) },
            }),
        remove: async () => {
            await rm(root, { recursive: true, force: true });
        },
    };
};
