// Runs the real `scripts/worktree` in a repository made for each test, with a stand-in for `docker`, first on its `PATH`,
// which answers with the containers a test gives it and records what it was asked to do, so no real one is stopped.
//
// Has no dependencies.
// fork-manifest:when dagger
// CI's `test` job runs it straight from the checkout, because the toolchain Dagger tests with has no `git`.
// fork-manifest:end

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, suite, test } from 'node:test';
// fork-manifest:when dagger
// eslint-disable-next-line import-x/no-relative-parent-imports -- The scripts are files here, not a package's exports
import { isInDaggerSource } from '../scripts/dagger-source.mjs';
// fork-manifest:end

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const script = path.join(workspaceRoot, 'scripts/worktree');

// Fails on arguments whose answer would differ from what a test set: `ps` without stopped containers, whole IDs or the
// labels read, `inspect` of another container, and `stats` without IDs, as it would then measure the whole machine
const fakeDocker = `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
ps)
    [ "$2 $3 $4" = '-a --no-trunc --format' ]
    folder='{{.Label "com.docker.compose.project.working_dir"}}\\t{{.Label "devcontainer.local_folder"}}'
    [ "$5" = "{{.ID}}\\t{{.State}}\\t{{.Label \\"com.docker.compose.project\\"}}\\t$folder" ]
    cat "$FAKE_DOCKER/containers"
    ;;
top)
    [ "$3 $4" = '-eo pid,args' ]
    [ ! -e "$FAKE_DOCKER/exited-$2" ]
    printf 'PID COMMAND\\n1 sh\\n'
    cat "$FAKE_DOCKER/top-$2" 2>/dev/null || true
    ;;
inspect)
    [ "\${!#}" = "$(cat /etc/hostname)" ]
    cat "$FAKE_DOCKER/self"
    ;;
stats)
    [ "$2 $3 $4" = '--no-stream --no-trunc --format' ]
    shift 5
    [ $# -gt 0 ]
    for id in "$@"; do
        memory="$(cat "$FAKE_DOCKER/memory-$id")"
        printf '%s %s\\n' "$id" "$memory"
    done
    ;;
compose | stop) printf '%s\\n' "$*" >> "$FAKE_DOCKER/calls" ;;
*) exit 1 ;;
esac
`;

const env = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    // Has the script look for its own container wherever the test runs
    REMOTE_CONTAINERS: 'true',
};

const git = (cwd, ...args) =>
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Git the script runs
    execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        env: { ...env, PATH: process.env.PATH },
    }).trim();

const commit = (cwd, message) => git(cwd, 'commit', '--quiet', '--allow-empty', '-m', message);

// Each line of a table, by its first column
const rows = stdout =>
    new Map(
        stdout.split('\n').map(line => {
            const [name, ...cells] = line.split(/ {2,}/v);
            return [name, cells];
        })
    );

const container = (id, folder, { state = 'running', workspace = false } = {}) =>
    [
        id,
        state,
        `repo_${path.basename(folder)}`,
        `${folder}/.devcontainer`,
        workspace ? folder : '',
    ].join('\t');

const options = {
    // Skipped where `git` isn't installed
    // fork-manifest:when dagger
    skip: isInDaggerSource(workspaceRoot) && 'The toolchain Dagger tests with has no git',
    // fork-manifest:end
};

suite('worktree', options, () => {
    let root;
    let main;
    let worktrees;
    let fake;

    const run = (args, cwd = main) => {
        const { status, stdout, stderr } = spawnSync(script, args, {
            cwd,
            encoding: 'utf8',
            env: { ...env, FAKE_DOCKER: fake, PATH: `${fake}:${process.env.PATH}` },
        });
        return { status, stdout, stderr };
    };

    const setContainers = (...lines) =>
        writeFile(path.join(fake, 'containers'), lines.map(line => `${line}\n`).join(''));

    const calls = async () => {
        const file = path.join(fake, 'calls');
        return existsSync(file) ? await readFile(file, 'utf8') : '';
    };

    beforeEach(async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'worktree-'));
        root = await realpath(directory);
        main = path.join(root, 'repo');
        worktrees = path.join(root, 'repo-worktrees');
        fake = path.join(root, 'fake');
        await mkdir(main);
        await mkdir(fake);
        await writeFile(path.join(fake, 'docker'), fakeDocker, { mode: 0o755 });
        await writeFile(path.join(fake, 'self'), 'elsewhere\n');
        await setContainers();
        git(main, 'init', '--quiet', '--initial-branch=main');
        commit(main, 'first');
        git(main, 'worktree', 'add', '--quiet', '-b', 'feat/x', path.join(worktrees, 'feat-x'));
    });

    afterEach(() => rm(root, { recursive: true, force: true }));

    suite('list', () => {
        test('Shows drift and uncommitted files', async () => {
            const folder = path.join(worktrees, 'feat-x');
            git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
            commit(main, 'second');
            commit(folder, 'one');
            commit(folder, 'two');
            await writeFile(path.join(folder, 'new'), '');

            const { status, stdout, stderr } = run(['list']);

            assert.equal(stderr, '');
            assert.equal(status, 0);
            const table = rows(stdout);
            assert.deepEqual(table.get('main'), ['main', 'none', '-', '-', '+1 -0', '0']);
            assert.deepEqual(table.get('feat-x'), ['feat/x', 'none', '-', '-', '+2 -1', '1']);
        });

        test('Sums the memory of what runs, and counts Claude sessions', async () => {
            const folder = path.join(worktrees, 'feat-x');
            await setContainers(
                container('a', folder, { workspace: true }),
                container('b', folder),
                container('c', folder, { state: 'exited' }),
                container('elsewhere', path.join(root, 'other-worktrees/y'), { workspace: true })
            );
            await writeFile(path.join(fake, 'memory-a'), '1.25GiB / 16GiB');
            await writeFile(path.join(fake, 'memory-b'), '256MiB / 16GiB');
            await writeFile(
                path.join(fake, 'top-a'),
                '2 claude --resume x\n3 /home/me/.local/share/claude/versions/2.1.0\n4 claude-like\n5 vim claude\n'
            );

            const { stdout, stderr } = run(['list']);

            assert.equal(stderr, '');
            assert.deepEqual(rows(stdout).get('feat-x').slice(1, 4), [
                'running 2/3',
                '1.5 GiB',
                '2',
            ]);
            assert.match(stdout, /With a running devcontainer: 1\./v);
            assert.doesNotMatch(stdout, /gone|other-worktrees/v);
        });

        test('Tells sidecars left running from a running devcontainer', async () => {
            const folder = path.join(worktrees, 'feat-x');
            await setContainers(
                container('a', folder, { workspace: true, state: 'exited' }),
                container('b', folder),
                container('c', main, { workspace: true, state: 'exited' })
            );
            await writeFile(path.join(fake, 'memory-b'), '80MiB / 16GiB');

            const { stdout } = run(['list']);

            const table = rows(stdout);
            assert.deepEqual(table.get('feat-x').slice(1, 4), ['sidecars only 1/2', '80 MiB', '-']);
            assert.deepEqual(table.get('main').slice(1, 4), ['stopped', '-', '-']);
            assert.match(stdout, /With a running devcontainer: 0\./v);
        });

        test('Lists worktrees elsewhere, missing and detached ones, and containers left behind', async () => {
            const agent = path.join(main, '.claude/worktrees/agent-1');
            git(main, 'worktree', 'add', '--quiet', '-b', 'worktree-agent-1', agent);
            git(main, 'worktree', 'add', '--quiet', '--detach', path.join(worktrees, 'loose'));
            commit(agent, 'work');
            await rm(path.join(worktrees, 'feat-x'), { recursive: true });
            await setContainers(
                container('a', path.join(worktrees, 'gone'), { state: 'exited' }),
                container('b', path.join(worktrees, 'gone'), { state: 'exited' })
            );

            const { status, stdout } = run(['list']);

            assert.equal(status, 0);
            const table = rows(stdout);
            assert.deepEqual(table.get(agent), ['+1 -0', '0']);
            assert.equal(table.get('loose')[0], '(detached)');
            assert.equal(table.get('feat-x').at(-1), 'folder missing');
            assert.match(stdout, /Worktrees without containers of their own: 1\./v);
            assert.equal(stdout.split('docker compose -p repo_gone down').length, 2);
        });

        test('Marks only what it could not read', async () => {
            const folder = path.join(worktrees, 'feat-x');
            await setContainers(container('a', folder, { workspace: true }));
            await writeFile(path.join(fake, 'exited-a'), '');
            await rm(path.join(folder, '.git'));

            const { status, stdout, stderr } = run(['list']);

            assert.equal(status, 0);
            assert.match(stderr, /can't measure containers/v);
            const table = rows(stdout);
            assert.deepEqual(table.get('main').slice(1), ['none', '-', '-', '?', '0']);
            assert.deepEqual(table.get('feat-x').slice(1), ['running 1/1', '?', '?', '+0 -0', '?']);
        });

        test('Says how to remove the containers of a deleted folder', async () => {
            const folder = path.join(worktrees, 'feat-x');
            await setContainers(container('a', folder, { state: 'exited' }));
            await rm(folder, { recursive: true });

            assert.match(run(['list']).stdout, /^docker compose -p repo_feat-x down$/mv);
        });

        test('Still lists worktrees when docker fails', async () => {
            await rm(path.join(fake, 'containers'));

            const { status, stdout, stderr } = run(['list']);

            assert.equal(status, 0);
            assert.match(stderr, /can't reach docker/v);
            assert.deepEqual(rows(stdout).get('feat-x').slice(1, 4), ['?', '?', '?']);
            assert.match(stdout, /With a running devcontainer: \?\./v);
        });
    });

    suite('stop', () => {
        const stopped = 'stop a b\n';
        let folder;

        beforeEach(async () => {
            folder = path.join(worktrees, 'feat-x');
            await setContainers(
                container('a', folder, { workspace: true }),
                container('b', folder)
            );
        });

        for (const [form, target] of [
            ['branch', () => 'feat/x'],
            ['folder name', () => 'feat-x'],
            ['path with a trailing slash', () => `${folder}/`],
        ]) {
            test(`Stops the containers of a ${form}`, async () => {
                const { status, stderr } = run(['stop', target()]);

                assert.equal(stderr, '');
                assert.equal(status, 0);
                assert.equal(await calls(), stopped);
                assert.ok(existsSync(folder));
            });
        }

        test('Stops the main checkout as `main`', async () => {
            await setContainers(container('c', main, { workspace: true }));

            assert.equal(run(['stop', 'main'], folder).status, 0);
            assert.equal(await calls(), 'stop c\n');
        });

        test('Refuses its own container from any folder, even with --force', async () => {
            await writeFile(path.join(fake, 'self'), 'a\n');

            const { status, stderr } = run(['stop', 'feat/x', '--force'], main);

            assert.equal(status, 1);
            assert.match(stderr, /the container this runs in/v);
            assert.equal(await calls(), '');
        });

        test("Refuses when it can't tell its own container", async () => {
            await rm(path.join(fake, 'self'));

            const { status, stderr } = run(['stop', 'feat/x']);

            assert.equal(status, 1);
            assert.match(stderr, /can't tell which container/v);
            assert.equal(await calls(), '');
        });

        test('Refuses while Claude runs there, unless forced', async () => {
            await writeFile(path.join(fake, 'top-b'), '2 claude\n');

            const { status, stderr } = run(['stop', 'feat/x']);

            assert.equal(status, 1);
            assert.match(stderr, /Claude sessions running in .*feat-x: 1/v);
            assert.equal(await calls(), '');

            assert.equal(run(['stop', 'feat/x', '--force']).status, 0);
            assert.equal(await calls(), stopped);
        });

        test("Refuses when it can't tell whether Claude runs there, unless forced", async () => {
            await writeFile(path.join(fake, 'exited-b'), '');

            assert.match(run(['stop', 'feat/x']).stderr, /can't tell whether Claude runs/v);
            assert.equal(await calls(), '');

            assert.equal(run(['stop', 'feat/x', '--force']).status, 0);
            assert.equal(await calls(), stopped);
        });

        test('Only stops what runs', async () => {
            await setContainers(
                container('a', folder, { workspace: true, state: 'exited' }),
                container('b', folder)
            );
            assert.equal(run(['stop', 'feat/x']).status, 0);
            assert.equal(await calls(), 'stop b\n');

            await setContainers(container('a', folder, { workspace: true, state: 'exited' }));
            assert.match(run(['stop', 'feat/x']).stdout, /already stopped/v);
            assert.equal(await calls(), 'stop b\n');
        });

        test('Refuses a second worktree', async () => {
            assert.match(run(['stop', 'main', 'feat/x']).stderr, /only one worktree/v);
            assert.equal(await calls(), '');
        });

        test('Fails without containers, or without docker', async () => {
            await setContainers();
            assert.match(run(['stop', 'feat/x']).stderr, /has no containers/v);

            await rm(path.join(fake, 'containers'));
            const { status, stderr } = run(['stop', 'feat/x']);
            assert.equal(status, 1);
            assert.match(stderr, /can't list containers/v);
        });
    });

    test('Keeps the name `main` for the main checkout', () => {
        git(main, 'switch', '--quiet', '-c', 'other');

        assert.match(run(['new', 'main', '--no-open']).stderr, /names the main checkout/v);
    });

    suite('rm', () => {
        let folder;

        beforeEach(async () => {
            folder = path.join(worktrees, 'feat-x');
            // Only a sidecar is left, which has no label of the devcontainer's
            await setContainers(container('b', folder));
        });

        test('Removes the containers and the worktree, given a trailing slash', async () => {
            const { status } = run(['rm', `${folder}/`]);

            assert.equal(status, 0);
            assert.equal(await calls(), 'compose -p repo_feat-x down\n');
            assert.ok(!existsSync(folder));
        });

        test('Refuses its own container, and keeps the worktree', async () => {
            await writeFile(path.join(fake, 'self'), 'b\n');

            assert.equal(run(['rm', 'feat/x', '--force']).status, 1);
            assert.equal(await calls(), '');
            assert.ok(existsSync(folder));
        });

        test('Refuses the main checkout, by name and by path', async () => {
            for (const target of ['main', `${main}/`]) {
                assert.match(run(['rm', target], folder).stderr, /the main checkout/v);
            }
            assert.equal(await calls(), '');
        });
    });
});
