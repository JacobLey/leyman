import type { Condition } from '#internal/lib/marker.js';
import type { Outcome, Resolved } from '#internal/lib/resolve.js';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { renderReport, runReport } from '#internal/lib/report.js';
import { createDirectory } from '#test/helpers/directory.js';
import { api, fakeGitHub, ok, pullResponse } from '#test/helpers/github.js';

const token = ['@drop', 'when'].join('-');
const now = Temporal.Instant.from('2026-11-18T12:00:00Z');
const sha = 'e8d2bdc501b3ba6f03922db5e595770d4763d9da';
const release = {
    tag: 'v1.1.0',
    publishedAt: Temporal.Instant.from('2026-11-05T09:30:00Z'),
    foundBy: 'ancestor',
} as const;
const notesRelease = { ...release, foundBy: 'notes' } as const;

const url = (number: number): Condition => ({
    kind: 'released',
    url: `https://github.com/o/r/pull/${number}`,
    owner: 'o',
    repo: 'r',
    type: 'pull',
    number,
});

const entry = (line: number, condition: Condition, outcome: Outcome): Resolved => ({
    path: 'a.ts',
    line,
    condition,
    outcome,
});

suite('renderReport', () => {
    test('Puts each outcome in its section, by urgency', () => {
        const resolved = [
            entry(1, url(1), { status: 'failed', error: 'GitHub answered 500' }),
            entry(2, url(2), { status: 'open' }),
            entry(3, url(3), { status: 'unreleased', sha }),
            entry(4, url(4), {
                status: 'waiting',
                dueAt: Temporal.Instant.from('2026-11-22T00:00:00Z'),
                release: notesRelease,
            }),
            entry(
                5,
                { kind: 'date', date: '2026-12-01' },
                {
                    status: 'waiting',
                    dueAt: Temporal.Instant.from('2026-12-01T00:00:00Z'),
                }
            ),
            entry(6, url(6), { status: 'closedUnmerged' }),
            entry(7, url(7), { status: 'closedNotPlanned' }),
            entry(8, url(8), { status: 'closedNoCommit' }),
            entry(15, url(15), { status: 'closedElsewhere', repository: 'owner/fork' }),
            entry(9, url(9), { status: 'noReleases', sha }),
            entry(10, url(10), { status: 'due', release }),
            entry(11, { kind: 'date', date: '2026-11-01' }, { status: 'due' }),
            entry(12, url(12), {
                sha,
                status: 'ambiguousTags',
                examples: ['@a/b@1.0.0', 'jest/v3.0.0'],
            }),
            entry(13, url(13), { sha, status: 'noReleases', tagPrefix: 'jest/v' }),
            entry(14, url(14), { status: 'due', release: notesRelease }),
        ];

        expect(renderReport(resolved, { now, minAge: '7d' })).to.equal(
            [
                '# drop-when report',
                '',
                '15 markers, at 2026-11-18T12:00Z, with a minimum release age of 7d.',
                '',
                '## Due',
                '',
                '- `a.ts:10` https://github.com/o/r/pull/10: released in `v1.1.0` on 2026-11-05T09:30Z',
                '- `a.ts:11` 2026-11-01',
                '- `a.ts:14` https://github.com/o/r/pull/14: released in `v1.1.0` on 2026-11-05T09:30Z, whose release notes link it',
                '',
                '## Decide by hand',
                '',
                '- `a.ts:6` https://github.com/o/r/pull/6: closed without merging',
                '- `a.ts:7` https://github.com/o/r/pull/7: closed as not planned',
                '- `a.ts:8` https://github.com/o/r/pull/8: closed with no commit named: point the marker at the pull request that fixed it',
                '- `a.ts:15` https://github.com/o/r/pull/15: closed by a commit in owner/fork: point the marker at the pull request that fixed it',
                '- `a.ts:9` https://github.com/o/r/pull/9: fixed by `e8d2bdc`, but the repository has no GitHub Releases to tell when it ships',
                "- `a.ts:12` https://github.com/o/r/pull/12: fixed by `e8d2bdc`, but releases aren't all tagged `<version>` or `v<version>` (`@a/b@1.0.0`, `jest/v3.0.0`): name the tags to follow with `tagged <prefix>*`",
                '- `a.ts:13` https://github.com/o/r/pull/13: fixed by `e8d2bdc`, but the repository has no GitHub Release tagged `jest/v*` to tell when it ships',
                '',
                '## Waiting',
                '',
                '- `a.ts:3` https://github.com/o/r/pull/3: fixed by `e8d2bdc`, in no release yet',
                '- `a.ts:4` https://github.com/o/r/pull/4: released in `v1.1.0` on 2026-11-05T09:30Z, whose release notes link it, due on 2026-11-22T00:00Z',
                '- `a.ts:5` 2026-12-01: due on 2026-12-01T00:00Z',
                '',
                '## Open',
                '',
                '- `a.ts:2` https://github.com/o/r/pull/2',
                '',
                '## Failed lookups',
                '',
                '- `a.ts:1` https://github.com/o/r/pull/1: GitHub answered 500',
                '',
            ].join('\n')
        );
    });

    test('Has only the header without markers', () => {
        expect(renderReport([], { now, minAge: '12h' })).to.equal(
            '# drop-when report\n\n0 markers, at 2026-11-18T12:00Z, with a minimum release age of 12h.\n'
        );
    });
});

suite('runReport', () => {
    const options = { cwd: '', paths: [], exclude: [], minAge: '7d', failOnDue: false };

    test('Rejects a minimum age it cannot read', async () => {
        expect(
            await runReport({ ...options, minAge: 'a week' }, { fetch: fakeGitHub({}).fetch, now })
        ).to.deep.equal({
            stdout: '',
            stderr: '--min-age must be whole days or hours, like 7d or 12h, got "a week"\n',
            exitCode: 1,
        });
    });

    test('Fails on a path that does not exist', async () => {
        const result = await runReport(
            { ...options, cwd: import.meta.dirname, paths: ['missing'] },
            { fetch: fakeGitHub({}).fetch, now }
        );
        expect(result).to.deep.equal({
            stdout: '',
            stderr: 'missing does not exist\n',
            exitCode: 1,
        });
    });

    suite('In a directory', () => {
        const withDirectory = beforeEach(async () => createDirectory());

        withDirectory.afterEach(async ({ directory }) => {
            await directory.cleanup();
        });

        withDirectory.test(
            'Fails on malformed markers, before any request',
            async ({ directory, write }) => {
                await write({
                    'a.ts': `// ${token} released https://github.com/o/r/pull/1\n// ${token} soon\n`,
                });
                const fake = fakeGitHub({});

                const result = await runReport(
                    { ...options, cwd: directory.path },
                    { fetch: fake.fetch, now }
                );
                expect(result).to.include({ stdout: '', exitCode: 1 });
                expect(result.stderr).to.contain('a.ts:2: expected');
                expect(fake.requests).to.deep.equal([]);
            }
        );

        withDirectory.test('Fails when a lookup fails', async ({ directory, write }) => {
            await write({ 'a.ts': `// ${token} released https://github.com/o/r/pull/1\n` });

            const result = await runReport(
                { ...options, cwd: directory.path },
                { fetch: fakeGitHub({}).fetch, now }
            );
            expect(result).to.include({ stderr: '', exitCode: 1 });
            expect(result.stdout).to.contain('## Failed lookups');
        });

        withDirectory.test('Sends the token', async ({ directory, write }) => {
            await write({ 'a.ts': `// ${token} released https://github.com/o/r/pull/1\n` });
            const fake = fakeGitHub({
                [`${api}/repos/o/r/pulls/1`]: ok(pullResponse({ number: 1, state: 'open' })),
            });

            const result = await runReport(
                { ...options, cwd: directory.path },
                { now, fetch: fake.fetch, token: 'secret' }
            );
            expect(result).to.include({ exitCode: 0 });
            expect(fake.requests[0]?.headers).to.have.property('authorization', 'Bearer secret');
        });

        withDirectory.test('Succeeds with a marker due', async ({ directory, write }) => {
            await write({ 'a.ts': `// ${token} 2026-11-01\n` });

            const result = await runReport(
                { ...options, cwd: directory.path },
                { fetch: fakeGitHub({}).fetch, now }
            );
            expect(result).to.deep.equal({
                stdout: '# drop-when report\n\n1 marker, at 2026-11-18T12:00Z, with a minimum release age of 7d.\n\n## Due\n\n- `a.ts:1` 2026-11-01\n',
                stderr: '',
                exitCode: 0,
            });
        });

        withDirectory.test(
            'Fails with a marker due, when asked to',
            async ({ directory, write }) => {
                await write({ 'a.ts': `// ${token} 2026-11-01\n` });

                const result = await runReport(
                    { ...options, cwd: directory.path, failOnDue: true },
                    { fetch: fakeGitHub({}).fetch, now }
                );
                expect(result).to.include({ exitCode: 1 });
            }
        );

        withDirectory.test(
            'Succeeds with nothing due, when asked to fail on due',
            async ({ directory, write }) => {
                await write({ 'a.ts': `// ${token} 2026-12-01\n` });

                const result = await runReport(
                    { ...options, cwd: directory.path, failOnDue: true },
                    { fetch: fakeGitHub({}).fetch, now }
                );
                expect(result).to.include({ exitCode: 0 });
            }
        );
    });
});
