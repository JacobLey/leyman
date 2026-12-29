// Runs the real script with a stand-in for `gh`, first on its `PATH`, which answers with the issues a test gives it and
// records what it was asked to do, so nothing reaches GitHub.
//
// Has no dependencies.
// fork-manifest:when dagger
// CI's `test` job runs it straight from the checkout, because the toolchain Dagger tests with has no `jq`.
// fork-manifest:end

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, suite, test } from 'node:test';
// fork-manifest:when dagger
// eslint-disable-next-line import-x/no-relative-parent-imports -- The scripts are files here, not a package's exports
import { isInDaggerSource } from '../scripts/dagger-source.mjs';
// fork-manifest:end

const script = path.resolve(import.meta.dirname, '../scripts/report-scheduled-run.sh');

// Applies `--jq` as `gh` does, to each page of issues in turn. Everything else only gets recorded, an argument a line
const fakeGh = `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = api ]; then
    printf '%s\\n' "$*" > "$FAKE_GH/query"
    jq -r "\${!#}" "$FAKE_GH/pages"
    exit "\${FAKE_GH_STATUS:-0}"
fi
printf '%s\\0' "$@" >> "$FAKE_GH/calls"
`;

const title = 'The nightly run fails';
const runUrl = 'https://github.com/owner/repo/actions/runs/42';

const options = {
    // Skipped where `jq` isn't installed
    // fork-manifest:when dagger
    skip:
        isInDaggerSource(path.resolve(import.meta.dirname, '../../..')) &&
        'The toolchain Dagger tests with has no jq',
    // fork-manifest:end
};

suite('report-scheduled-run', options, () => {
    let directory;

    beforeEach(async () => {
        directory = await mkdtemp(path.join(tmpdir(), 'report-scheduled-run-'));
        await writeFile(path.join(directory, 'gh'), fakeGh, { mode: 0o755 });
        await writeFile(path.join(directory, 'calls'), '');
    });

    afterEach(() => rm(directory, { recursive: true, force: true }));

    const report = async (results, { event = 'schedule', pages = [[]], status = '0' } = {}) => {
        await writeFile(
            path.join(directory, 'pages'),
            pages.map(page => JSON.stringify(page)).join('\n')
        );
        const needs = Object.fromEntries(
            Object.entries(results).map(([job, result]) => [job, { result, outputs: {} }])
        );
        const run = spawnSync(script, {
            encoding: 'utf8',
            env: {
                PATH: `${directory}:${process.env.PATH}`,
                FAKE_GH: directory,
                FAKE_GH_STATUS: status,
                GITHUB_SERVER_URL: 'https://github.com',
                GITHUB_REPOSITORY: 'owner/repo',
                GITHUB_RUN_ID: '42',
                GITHUB_EVENT_NAME: event,
                TITLE: title,
                NEEDS: JSON.stringify(needs),
            },
        });
        const calls = await readFile(path.join(directory, 'calls'), 'utf8');
        return { status: run.status, call: calls.split('\0').slice(0, -1) };
    };

    test('Opens an issue naming each job that did not succeed', async () => {
        const { status, call } = await report({
            test: 'success',
            floors: 'failure',
            slow: 'cancelled',
            after: 'skipped',
        });

        assert.equal(status, 0);
        assert.deepEqual(call.slice(0, -1), [
            'issue',
            'create',
            '--repo',
            'owner/repo',
            '--title',
            title,
            '--body',
        ]);
        assert.ok(
            call
                .at(-1)
                .startsWith(
                    `[This run](${runUrl}) failed:\n\n- \`floors\`: failure\n- \`slow\`: cancelled\n- \`after\`: skipped\n\n`
                ),
            call.at(-1)
        );
    });

    test('Comments on the open issue rather than opening another', async () => {
        const { status, call } = await report(
            { test: 'failure' },
            { pages: [[{ number: 6, title: 'Another' }], [{ number: 7, title }]] }
        );

        assert.equal(status, 0);
        assert.deepEqual(call, [
            'issue',
            'comment',
            '7',
            '--repo',
            'owner/repo',
            '--body',
            `[This run](${runUrl}) failed:\n\n- \`test\`: failure`,
        ]);
    });

    test('Closes the open issue once a run passes', async () => {
        const { status, call } = await report(
            { test: 'success', floors: 'success' },
            { pages: [[{ number: 7, title }]] }
        );

        assert.equal(status, 0);
        assert.deepEqual(call, [
            'issue',
            'close',
            '7',
            '--repo',
            'owner/repo',
            '--comment',
            `[This run](${runUrl}) passed.`,
        ]);
    });

    test('Closes the open issue once a run started by hand passes', async () => {
        const { status, call } = await report(
            { test: 'success' },
            { event: 'workflow_dispatch', pages: [[{ number: 7, title }]] }
        );

        assert.equal(status, 0);
        assert.deepEqual(call.slice(0, 3), ['issue', 'close', '7']);
    });

    for (const [state, issues] of [
        ['no issue', []],
        ['an issue', [{ number: 7, title }]],
    ]) {
        test(`Reports no failure of a run started by hand with ${state} open`, async () => {
            const { status, call } = await report(
                { test: 'failure' },
                { event: 'workflow_dispatch', pages: [issues] }
            );

            assert.equal(status, 0);
            assert.deepEqual(call, []);
        });
    }

    test('Does nothing when a run passes with no issue open', async () => {
        const { status, call } = await report(
            { test: 'success' },
            { pages: [[{ number: 6, title: 'Another' }]] }
        );

        assert.equal(status, 0);
        assert.deepEqual(call, []);
    });

    test('Looks only among the open issues the workflows opened, and never at a pull request', async () => {
        const { call } = await report(
            { test: 'failure' },
            { pages: [[{ title, number: 8, pull_request: {} }]] }
        );

        assert.equal(call[1], 'create');
        const query = await readFile(path.join(directory, 'query'), 'utf8');
        assert.ok(
            query.startsWith(
                'api --method GET --paginate repos/owner/repo/issues -f state=open -f creator=github-actions[bot] --jq '
            ),
            query
        );
    });

    test('Fails rather than open a second issue when the open ones cannot be listed', async () => {
        const { status, call } = await report({ test: 'failure' }, { status: '1' });

        assert.equal(status, 1);
        assert.deepEqual(call, []);
    });
});
