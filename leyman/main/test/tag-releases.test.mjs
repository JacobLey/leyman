// Runs the real script in a shallow clone of a repository made for each test, as `actions/checkout` leaves one, with a
// stand-in for the npm registry. Provenance is npm's own for punycode-esm@1.0.16, with a test's commits put in.
//
// Has no dependencies.
// fork-manifest:when dagger
// CI's `test` job runs it straight from the checkout, because the toolchain Dagger tests with has no `git`.
// fork-manifest:end

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, suite, test } from 'node:test';
// fork-manifest:when dagger
// eslint-disable-next-line import-x/no-relative-parent-imports -- The scripts are files here, not a package's exports
import { isInDaggerSource } from '../scripts/dagger-source.mjs';
// fork-manifest:end

const script = path.resolve(import.meta.dirname, '../scripts/tag-releases.mjs');
const attestations = await readFile(
    path.join(import.meta.dirname, 'data/punycode-esm-1.0.16-attestations.json'),
    'utf8'
);

const mainRef = 'refs/heads/main';
const releaseRef = 'refs/heads/release/punycode-esm-1.x';
const releaseCommit = '83c57843386285c40bfc3b0991f12005e5164aad';
const leyman = 'https://github.com/JacobLey/leyman';

const gitEnv = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const git = (cwd, ...args) =>
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the Git the script runs
    execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).trim();

// The real provenance, as if the run had been on another ref and commit
const attestationsOf = ({
    commit,
    ref = mainRef,
    repository = leyman,
    workflow = '.github/workflows/ci.yml',
}) => {
    const document = JSON.parse(attestations);
    const { dsseEnvelope } = document.attestations[1].bundle;
    const statement = decoder
        .decode(Uint8Array.fromBase64(dsseEnvelope.payload))
        .replaceAll(leyman, () => repository)
        .replaceAll(releaseRef, () => ref)
        .replaceAll(releaseCommit, () => commit)
        .replaceAll('.github/workflows/ci.yml', () => workflow);
    dsseEnvelope.payload = encoder.encode(statement).toBase64();
    return JSON.stringify(document);
};

const options = {
    // Skipped where `git` isn't installed
    // fork-manifest:when dagger
    skip:
        isInDaggerSource(path.resolve(import.meta.dirname, '../../..')) &&
        'The toolchain Dagger tests with has no git',
    // fork-manifest:end
};

suite('tag-releases', options, () => {
    let directory;
    let origin;
    let registry;
    let answers;
    let requested;

    // Commits a package.json for each package, and returns the commit
    const commit = async packages => {
        for (const [name, version] of Object.entries(packages)) {
            const packageDirectory = path.join(origin, 'packages', name);
            await mkdir(packageDirectory, { recursive: true });
            await writeFile(
                path.join(packageDirectory, 'package.json'),
                JSON.stringify({ name, version }, undefined, 2)
            );
        }
        git(origin, 'add', '.');
        git(origin, 'commit', '--quiet', '--allow-empty', '--message', 'Test');
        return git(origin, 'rev-parse', 'HEAD');
    };

    const tags = () =>
        Object.fromEntries(
            git(origin, 'for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/tags')
                .split('\n')
                .filter(line => line !== '')
                .map(line => line.split(' '))
        );

    // Runs the script as the `publish` job of a push to the branch does
    const run = async (results, ref = mainRef) => {
        const checkout = path.join(directory, 'checkout');
        const url = `file://${origin}`;
        const branch = ref.slice('refs/heads/'.length);
        git(directory, 'clone', '--quiet', '--depth=1', `--branch=${branch}`, url, checkout);
        const output = path.join(directory, 'output');
        await writeFile(output, '');
        const child = spawn(process.execPath, [script, url], {
            cwd: checkout,
            env: {
                ...gitEnv,
                GITHUB_OUTPUT: output,
                GITHUB_REF: ref,
                GITHUB_REPOSITORY: 'JacobLey/leyman',
                GITHUB_SERVER_URL: 'https://github.com',
                GITHUB_WORKFLOW_REF: `JacobLey/leyman/.github/workflows/ci.yml@${ref}`,
                NPM_REGISTRY_URL: `http://127.0.0.1:${registry.address().port}`,
                RESULTS: results.join('\n'),
            },
        });
        let log = '';
        for (const stream of [child.stdout, child.stderr]) {
            stream.on('data', data => {
                log += data;
            });
        }
        const [status] = await once(child, 'close');
        return { status, log, output: await readFile(output, 'utf8') };
    };

    beforeEach(async () => {
        directory = await mkdtemp(path.join(tmpdir(), 'tag-releases-'));
        origin = path.join(directory, 'origin');
        git(directory, 'init', '--quiet', '--initial-branch=main', origin);
        answers = new Map();
        requested = [];
        registry = createServer((req, res) => {
            const version = decodeURIComponent(req.url.replace('/-/npm/v1/attestations/', ''));
            requested.push(version);
            const { status = 200, body } = answers.get(version) ?? {
                status: 404,
                body: '{"error":"Not found"}',
            };
            res.writeHead(status).end(body);
        });
        registry.listen(0, '127.0.0.1');
        await once(registry, 'listening');
    });

    afterEach(async () => {
        registry.closeAllConnections();
        registry.close();
        await rm(directory, { recursive: true, force: true });
    });

    test('Tags what this run published at its commit, without asking for provenance', async () => {
        await commit({ a: '1.0.0' });
        const head = await commit({ '@scope/b': '2.0.0' });

        const { status, output } = await run(['published a@1.0.0', 'published @scope/b@2.0.0']);

        assert.equal(status, 0);
        assert.deepEqual(tags(), { 'a@1.0.0': head, '@scope/b@2.0.0': head });
        assert.equal(output, 'tags=a@1.0.0 @scope/b@2.0.0\n');
        assert.deepEqual(requested, []);
    });

    test('Does nothing when every version on npm has its tag', async () => {
        const head = await commit({ a: '1.0.0', b: '1.0.0' });
        git(origin, 'tag', 'a@1.0.0');
        git(origin, 'tag', '--annotate', '--message=By hand', 'b@1.0.0');
        const before = tags();
        await commit({});

        const { status, output } = await run(['on npm a@1.0.0', 'already published b@1.0.0']);

        assert.equal(status, 0);
        assert.equal(before['a@1.0.0'], head);
        assert.deepEqual(tags(), before);
        assert.equal(output, 'tags=\n');
        assert.deepEqual(requested, []);
    });

    test('Tags what an earlier run left untagged at the commit it was published from', async () => {
        const first = await commit({ a: '1.0.0', '@scope/b': '1.0.0' });
        const second = await commit({ c: '1.0.0' });
        const head = await commit({ d: '1.0.0' });
        answers.set('a@1.0.0', { body: attestationsOf({ commit: first }) });
        answers.set('@scope/b@1.0.0', { body: attestationsOf({ commit: second }) });

        const { status, output } = await run([
            'on npm a@1.0.0',
            'already published @scope/b@1.0.0',
            'published d@1.0.0',
        ]);

        assert.equal(status, 0);
        assert.deepEqual(tags(), { 'a@1.0.0': first, '@scope/b@1.0.0': second, 'd@1.0.0': head });
        assert.equal(output, 'tags=d@1.0.0 a@1.0.0 @scope/b@1.0.0\n');
    });

    test('Fails for each version it cannot place, once the others are tagged', async () => {
        const first = await commit({ a: '1.0.0' });
        const head = await commit({});
        git(origin, 'switch', '--quiet', '--create', 'side');
        const aside = await commit({});
        git(origin, 'switch', '--quiet', 'main');
        const noProvenance = JSON.parse(attestations);
        noProvenance.attestations.pop();
        const absent = 'f'.repeat(40);
        answers = new Map(
            Object.entries({
                'a@1.0.0': { body: attestationsOf({ commit: first }) },
                'publish-only@1.0.0': { body: JSON.stringify(noProvenance) },
                'fork@1.0.0': {
                    body: attestationsOf({
                        commit: first,
                        repository: 'https://github.com/other/leyman',
                    }),
                },
                'workflow@1.0.0': {
                    body: attestationsOf({
                        commit: first,
                        workflow: '.github/workflows/other.yml',
                    }),
                },
                'aside@1.0.0': { body: attestationsOf({ commit: aside }) },
                'absent@1.0.0': { body: attestationsOf({ commit: absent }) },
                'option@1.0.0': { body: attestationsOf({ commit: '--all' }) },
                'down@1.0.0': { status: 503, body: '' },
                'garbled@1.0.0': { body: '<html>' },
            })
        );

        const { status, log, output } = await run([
            'on npm none@1.0.0',
            ...answers.keys().map(version => `on npm ${version}`),
            'published new@1.0.0',
            'failed refused@1.0.0: exit code: 1',
        ]);

        assert.equal(status, 1);
        assert.deepEqual(tags(), { 'a@1.0.0': first, 'new@1.0.0': head });
        assert.equal(output, 'tags=new@1.0.0 a@1.0.0\n');
        const errors = Object.fromEntries(
            log
                .matchAll(/^::error::(?<version>\S+) .*?by hand: (?<reason>.*)\. If it was/gmv)
                .map(({ groups }) => [groups.version, groups.reason])
        );
        const { 'garbled@1.0.0': garbled, ...reasons } = errors;
        assert.match(garbled, /JSON/v);
        assert.deepEqual(reasons, {
            'none@1.0.0': 'npm has no provenance for it',
            'publish-only@1.0.0': 'npm has no provenance for it',
            'fork@1.0.0':
                '.github/workflows/ci.yml of https://github.com/other/leyman published it',
            'workflow@1.0.0': `.github/workflows/other.yml of ${leyman} published it`,
            'aside@1.0.0': `its provenance names ${aside}, which isn't in the history of ${mainRef}`,
            'absent@1.0.0': `its provenance names ${absent}, which isn't in the history of ${mainRef}`,
            'option@1.0.0': 'its provenance names no commit',
            'down@1.0.0': 'npm answered 503 for its provenance',
        });
        assert.match(log, /^::error::failed refused@1\.0\.0: exit code: 1$/mv);
    });

    test("Reads npm's own document", async () => {
        await commit({ 'punycode-esm': '1.0.15' });
        git(origin, 'switch', '--quiet', '--create', releaseRef.slice('refs/heads/'.length));
        await commit({ 'punycode-esm': '1.0.16' });
        answers.set('punycode-esm@1.0.16', { body: attestations });

        const { status, log } = await run(['on npm punycode-esm@1.0.16'], releaseRef);

        // The commit its tag is on (https://github.com/JacobLey/leyman/tree/punycode-esm@1.0.16)
        assert.equal(status, 1);
        assert.ok(
            log.includes(`its provenance names ${releaseCommit}, which isn't in the history`),
            log
        );
    });

    test("Leaves main's versions alone on a release branch", async () => {
        await commit({ a: '1.0.0', b: '3.0.0' });
        git(origin, 'switch', '--quiet', '--create', releaseRef.slice('refs/heads/'.length));
        const released = await commit({ a: '0.9.1' });
        await commit({});
        git(origin, 'switch', '--quiet', 'main');
        await commit({ b: '3.0.1' });
        answers.set('a@0.9.1', { body: attestationsOf({ commit: released, ref: releaseRef }) });

        // Nothing is known of b@3.0.0, which would fail main
        const { status, log } = await run(['on npm a@0.9.1', 'on npm b@3.0.0'], releaseRef);

        assert.equal(status, 0);
        assert.deepEqual(tags(), { 'a@0.9.1': released });
        assert.deepEqual(requested, ['a@0.9.1']);
        assert.match(log, /^::notice::b@3\.0\.0 has no tag, and is main's to tag$/mv);
    });

    test("Leaves a release branch's versions alone on main", async () => {
        const head = await commit({ a: '1.0.0' });
        answers.set('a@1.0.0', { body: attestationsOf({ commit: head, ref: releaseRef }) });

        const { status, log } = await run(['on npm a@1.0.0']);

        assert.equal(status, 0);
        assert.deepEqual(tags(), {});
        assert.ok(
            log.includes(`::notice::a@1.0.0 has no tag, and was published from ${releaseRef}`)
        );
    });

    test('Leaves a tag that is already elsewhere, and reports none as pushed', async () => {
        const first = await commit({ a: '1.0.0' });
        git(origin, 'tag', 'a@1.0.0');
        await commit({ b: '1.0.0' });

        const { status, log, output } = await run(['published a@1.0.0', 'published b@1.0.0']);

        assert.equal(status, 1);
        assert.match(log, /git push failed/v);
        assert.deepEqual(tags(), { 'a@1.0.0': first });
        assert.equal(output, 'tags=\n');
    });
});
