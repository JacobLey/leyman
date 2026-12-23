// Runs the real script on a copy of the repository, where a demo's README has changed since its page was generated.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, suite, test } from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const root = path.resolve(import.meta.dirname, '../..');
const notCopied = new Set([
    '.git',
    '.nx',
    'coverage',
    'dist',
    'dist-test',
    'node_modules',
    'target',
]);
const rootFilesNotCopied = new Set([
    '.claude-config',
    '.coverage',
    '.devcontainer',
    '.package-surface',
    '.pnpm-store',
    'plans',
]);
const page = 'docs/src/demos/read-through-cache/index.md';

suite('populate-docs', () => {
    let copy;

    beforeEach(async () => {
        copy = await mkdtemp(path.join(tmpdir(), 'populate-docs-'));
        await cp(root, copy, {
            recursive: true,
            verbatimSymlinks: true,
            filter: source =>
                !notCopied.has(path.basename(source)) &&
                !rootFilesNotCopied.has(path.relative(root, source)),
        });
        // The dependencies of the script, and of those it imports from there
        for (const project of ['docs', 'leyman/main']) {
            await symlink(
                path.join(root, project, 'node_modules'),
                path.join(copy, project, 'node_modules')
            );
        }
        await appendFile(path.join(copy, 'demos/read-through-cache/README.md'), '\nA new line.\n');
    });
    afterEach(async () => {
        await rm(copy, { recursive: true, force: true });
    });

    const readPage = async () => readFile(path.join(copy, page), 'utf8');
    const populateDocs = async CI =>
        execFileAsync(process.execPath, [path.join(copy, 'docs/scripts/populate-docs.mjs')], {
            env: { ...process.env, CI },
        });

    test('Fails in CI on a stale page, and writes nothing', async () => {
        const before = await readPage();

        await assert.rejects(populateDocs('true'), error => {
            assert.match(error.stderr, /PopulateFilesCheckError: File \S+ not up to date/v);
            assert.ok(error.stderr.includes(path.join(copy, page)));
            return true;
        });

        assert.equal(await readPage(), before);
    });

    test('Writes a stale page outside of CI', async () => {
        const { stdout } = await populateDocs('false');

        assert.equal(stdout, `Wrote ${page} (content-changed)\n`);
        assert.match(await readPage(), /A new line\./v);
    });
});
