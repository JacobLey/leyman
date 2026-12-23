// Runs the real Nx in a workspace of its own, where a task ends when the test writes the file it waits for, so nothing
// here depends on how fast the machine is.

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, mock, suite, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('../scripts/nx-run-lock.mjs', import.meta.url));
const nodeModules = fileURLToPath(new URL('../node_modules', import.meta.url));

// This may itself be a task of a run, whose settings and lock are not this workspace's
const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('NX_'))
);
Object.assign(env, { NX_DAEMON: 'false', NX_TUI: 'false', NO_COLOR: '1' });

const waitMs = 60_000;
const pollMs = 25;

const commands = (...lines) => ({
    executor: 'nx:run-commands',
    options: { command: lines.join(' && ') },
});

const until = async (condition, description) => {
    const deadline = Date.now() + waitMs;
    while (!(await condition())) {
        assert.ok(Date.now() < deadline, `Timed out waiting for ${description()}`);
        await sleep(pollMs);
    }
};

suite('nx-run-lock', { skip: process.platform !== 'linux' && 'It needs Linux' }, () => {
    let root;
    let runs = [];

    const nx = (target, extraEnv = {}) => {
        const child = spawn(path.join(nodeModules, '.bin/nx'), ['run', target], {
            cwd: root,
            env: { ...env, ...extraEnv },
        });
        const run = { child, output: '', done: once(child, 'close') };
        for (const stream of [child.stdout, child.stderr]) {
            stream.on('data', data => {
                run.output += data;
            });
        }
        run.prints = text =>
            until(
                () => run.output.includes(text),
                () => `"${text}" in:\n${run.output}`
            );
        run.succeeds = async () => {
            const [code] = await run.done;
            assert.equal(code, 0, run.output);
        };
        runs.push(run);
        return run;
    };
    const finishBuild = () => writeFile(path.join(root, 'finish-build'), '');
    const exists = file =>
        until(
            () => existsSync(path.join(root, file)),
            () => file
        );

    before(async () => {
        root = await mkdtemp(path.join(tmpdir(), 'nx-run-lock-'));
        const files = {
            'package.json': { name: 'root', private: true },
            'nx.json': { analytics: false, neverConnectToCloud: true, plugins: [script] },
            'project.json': {
                name: 'app',
                targets: {
                    // `mkdir` fails if another run is in it
                    build: commands(
                        'mkdir building',
                        'touch build-started',
                        'until [ -e finish-build ]; do sleep 0.05; done',
                        'rmdir building'
                    ),
                    quick: commands('[ ! -e building ]', 'touch quick-ran'),
                    nested: commands('nx run app:quick'),
                    serve: {
                        ...commands(
                            `exec node ${script} release sh -c 'echo $$ > server-pid; exec sleep 600'`
                        ),
                        continuous: true,
                    },
                },
            },
            'source.json': {},
        };
        for (const [file, content] of Object.entries(files)) {
            await writeFile(path.join(root, file), JSON.stringify(content));
        }
        await writeFile(
            path.join(root, '.gitignore'),
            [
                'node_modules',
                '.nx',
                'build-started',
                'finish-build',
                'quick-ran',
                'server-pid',
                '',
            ].join('\n')
        );
        await symlink(nodeModules, path.join(root, 'node_modules'));
    });

    beforeEach(async () => {
        for (const file of [
            'building',
            'build-started',
            'finish-build',
            'quick-ran',
            'server-pid',
        ]) {
            await rm(path.join(root, file), { recursive: true, force: true });
        }
    });

    afterEach(async () => {
        await finishBuild();
        for (const { child, done } of runs) {
            child.kill('SIGTERM');
            await done;
        }
        runs = [];
    });

    after(() => rm(root, { recursive: true, force: true }));

    test('A run waits for the one in progress, and says which', async () => {
        const build = nx('app:build');
        await exists('build-started');
        const quick = nx('app:quick');
        await quick.prints(
            `Waiting for the Nx run in progress in this worktree to finish: \`nx run app:build\` (pid ${build.child.pid}, started `
        );
        await finishBuild();

        await build.succeeds();
        await quick.succeeds();
        assert.ok(!build.output.includes('Waiting'), build.output);
    });

    test('A run fails when a file changed while it waited', async () => {
        const build = nx('app:build');
        await exists('build-started');
        const quick = nx('app:quick');
        await quick.prints('Waiting for the Nx run in progress');
        await writeFile(path.join(root, 'source.json'), '{"changed":true}');
        await finishBuild();

        await build.succeeds();
        const [code] = await quick.done;
        assert.notEqual(code, 0);
        assert.match(
            quick.output,
            /source\.json changed while this run waited for another, after Nx had hashed it\. Run this again/v
        );
        assert.ok(!existsSync(path.join(root, 'quick-ran')));
    });

    test('A run gives up on one that takes too long', async () => {
        nx('app:build');
        await exists('build-started');
        const quick = nx('app:quick', { NX_RUN_LOCK_MAX_WAIT_MS: '100' });

        const [code] = await quick.done;
        assert.notEqual(code, 0);
        assert.match(
            quick.output,
            /is still going: `nx run app:build` \(pid \d+, started \d+s ago\)\. Run this again once it finishes/v
        );
        assert.ok(!existsSync(path.join(root, 'quick-ran')));
    });

    test('A task can run Nx', async () => {
        const nested = nx('app:nested');

        await nested.succeeds();
        assert.ok(existsSync(path.join(root, 'quick-ran')));
        assert.ok(!nested.output.includes('Waiting'), nested.output);
    });

    test('A killed run frees the lock once its tasks end', async () => {
        const build = nx('app:build');
        await exists('build-started');
        build.child.kill('SIGKILL');
        const quick = nx('app:quick');
        await quick.prints('Waiting for what is left of an Nx run that is gone: pid ');
        await finishBuild();

        await quick.succeeds();
    });

    test('A dev server does not keep the lock, even when its run is killed', async () => {
        const serve = nx('app:serve');
        await exists('server-pid');
        const whileUp = nx('app:quick');
        await whileUp.succeeds();
        assert.ok(!whileUp.output.includes('Waiting'), whileUp.output);

        serve.child.kill('SIGKILL');
        const pid = Number(await readFile(path.join(root, 'server-pid'), 'utf8'));
        try {
            const afterKill = nx('app:quick');
            await afterKill.succeeds();
            assert.ok(!afterKill.output.includes('Waiting'), afterKill.output);
        } finally {
            process.kill(pid);
        }
    });

    suite('Goes on without a lock that does not work', () => {
        const message = /doesn't work here: (?<reason>.+)\. Don't start another run/v;

        test('On another system', async () => {
            const warn = mock.method(console, 'warn', () => {});
            const platform = Object.getOwnPropertyDescriptor(process, 'platform');
            const outer = process.env.NX_RUN_LOCK;
            Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
            try {
                const { preTasksExecution } = await import(pathToFileURL(script).href);
                await preTasksExecution(undefined, { argv: ['node', 'nx'], workspaceRoot: root });
            } finally {
                Object.defineProperty(process, 'platform', platform);
                warn.mock.restore();
                if (outer === undefined) {
                    delete process.env.NX_RUN_LOCK;
                } else {
                    process.env.NX_RUN_LOCK = outer;
                }
            }
            assert.equal(warn.mock.callCount(), 1);
            assert.equal(
                message.exec(warn.mock.calls[0].arguments[0])?.groups.reason,
                'it needs Linux'
            );
        });

        test('In the Nx daemon', async () => {
            const { stderr } = await promisify(execFile)(
                process.execPath,
                [
                    '--input-type=module',
                    '--eval',
                    `import { preTasksExecution } from ${JSON.stringify(pathToFileURL(script).href)};
                    await preTasksExecution(undefined, { argv: [], workspaceRoot: ${JSON.stringify(root)} });`,
                    '/nx/daemon/server/start.js',
                ],
                { env }
            );
            assert.equal(
                message.exec(stderr)?.groups.reason,
                'the Nx daemon is on, and would keep it after the run'
            );
        });
    });

    test('Release starts the command when the lock is free already', async () => {
        const { stdout } = await promisify(execFile)(
            process.execPath,
            [script, 'release', 'sh', '-c', 'echo up; printenv NX_RUN_LOCK || true'],
            { env: { ...env, NX_RUN_LOCK: 'nx-run-nobody:1' } }
        );
        assert.equal(stdout, 'up\n');
    });

    test('Release needs a command', async () => {
        await assert.rejects(promisify(execFile)(process.execPath, [script, 'release'], { env }), {
            code: 1,
            stderr: /Usage: node nx-run-lock\.mjs release <command> \[args\.\.\.\]/v,
        });
    });
});
