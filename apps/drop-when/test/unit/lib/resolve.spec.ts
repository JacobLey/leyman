import type { Condition, Marker } from '#internal/lib/marker.js';
import type { Outcome } from '#internal/lib/resolve.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { GitHub } from '#internal/lib/github.js';
import { resolveMarker } from '#internal/lib/resolve.js';
import {
    api,
    closedEvent,
    compareResponse,
    fakeGitHub,
    issueResponse,
    ok,
    otherEvent,
    pullResponse,
    releaseResponse,
} from '#test/helpers/github.js';

const repo = `${api}/repos/owner/repo`;
const sha = 'e8d2bdc501b3ba6f03922db5e595770d4763d9da';
const timing = {
    minAge: Temporal.Duration.from({ hours: 168 }),
    now: Temporal.Instant.from('2026-11-18T12:00:00Z'),
};

const released = (type: 'issues' | 'pull', number: number, tagPrefix?: string): Condition => ({
    kind: 'released',
    url: `https://github.com/owner/repo/${type}/${number}`,
    owner: 'owner',
    repo: 'repo',
    type,
    number,
    ...(tagPrefix !== undefined && { tagPrefix }),
});

const resolve = async (
    condition: Condition,
    routes: Parameters<typeof fakeGitHub>[0]
): Promise<Outcome> => {
    const marker: Marker = { path: 'a.ts', line: 1, condition };
    const { outcome } = await resolveMarker(
        new GitHub({ fetch: fakeGitHub(routes).fetch }),
        marker,
        timing
    );
    return outcome;
};

const mergedPull = {
    [`${repo}/pulls/7`]: ok(
        pullResponse({ number: 7, state: 'closed', mergedAt: '2026-11-01T00:00:00Z', sha })
    ),
};

suite('resolveMarker', () => {
    suite('Date', () => {
        test('Is due from the start of the day, UTC', async () => {
            expect(await resolve({ kind: 'date', date: '2026-11-18' }, {})).to.deep.equal({
                status: 'due',
            });
        });

        test('Waits for a later day', async () => {
            expect(await resolve({ kind: 'date', date: '2026-11-19' }, {})).to.deep.equal({
                status: 'waiting',
                dueAt: Temporal.Instant.from('2026-11-19T00:00:00Z'),
            });
        });
    });

    suite('Pull request', () => {
        test('Is open', async () => {
            expect(
                await resolve(released('pull', 7), {
                    [`${repo}/pulls/7`]: ok(pullResponse({ number: 7, state: 'open' })),
                })
            ).to.deep.equal({ status: 'open' });
        });

        test('Is closed without merging', async () => {
            expect(
                await resolve(released('pull', 7), {
                    [`${repo}/pulls/7`]: ok(pullResponse({ number: 7, state: 'closed' })),
                })
            ).to.deep.equal({ status: 'closedUnmerged' });
        });

        test('Is due once the first release containing it is old enough', async () => {
            expect(
                await resolve(released('pull', 7), {
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok([
                        releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-05T00:00:00Z' }),
                    ]),
                    [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(compareResponse('behind')),
                })
            ).to.deep.equal({
                status: 'due',
                release: {
                    tag: 'v1.1.0',
                    publishedAt: Temporal.Instant.from('2026-11-05T00:00:00Z'),
                    foundBy: 'ancestor',
                },
            });
        });

        test('Waits until the release is old enough', async () => {
            expect(
                await resolve(released('pull', 7), {
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok([
                        releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-15T00:00:00Z' }),
                    ]),
                    [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(
                        compareResponse('identical')
                    ),
                })
            ).to.deep.equal({
                status: 'waiting',
                dueAt: Temporal.Instant.from('2026-11-22T00:00:00Z'),
                release: {
                    tag: 'v1.1.0',
                    publishedAt: Temporal.Instant.from('2026-11-15T00:00:00Z'),
                    foundBy: 'ancestor',
                },
            });
        });

        test('Takes the oldest release after the merge whose tag contains it', async () => {
            const outcome = await resolve(released('pull', 7), {
                ...mergedPull,
                [`${repo}/releases?per_page=100`]: ok([
                    releaseResponse({ tag: 'v2.0.0', publishedAt: '2026-11-04T00:00:00Z' }),
                    releaseResponse({ tag: 'v1.2.0', publishedAt: '2026-11-03T00:00:00Z' }),
                    releaseResponse({ tag: '1.1.2', publishedAt: '2026-11-03T00:00:00Z' }),
                    releaseResponse({ tag: 'v1.1.1', publishedAt: '2026-11-02T00:00:00Z' }),
                    // Before the merge, so never compared: the fake answers 404 for it
                    releaseResponse({ tag: 'v1.0.0', publishedAt: '2026-10-01T00:00:00Z' }),
                ]),
                // A backport branch, without the fix
                [`${repo}/compare/v1.1.1...${sha}?per_page=1`]: ok(compareResponse('diverged')),
                [`${repo}/compare/1.1.2...${sha}?per_page=1`]: ok(compareResponse('ahead')),
                [`${repo}/compare/v1.2.0...${sha}?per_page=1`]: ok(compareResponse('behind')),
            });
            expect(outcome).to.have.nested.property('release.tag', 'v1.2.0');
        });

        test('Ignores drafts and prereleases', async () => {
            expect(
                await resolve(released('pull', 7), {
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok([
                        releaseResponse({
                            tag: 'v2.0.0-rc.1',
                            publishedAt: '2026-11-02T00:00:00Z',
                            prerelease: true,
                        }),
                        releaseResponse({ tag: 'v2.0.0', publishedAt: null, draft: true }),
                    ]),
                })
            ).to.deep.equal({ status: 'noReleases', sha });
        });

        suite('Tags', () => {
            test('Leaves it to decide by hand when releases are not all plain', async () => {
                expect(
                    await resolve(released('pull', 7), {
                        ...mergedPull,
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({ tag: 'v2.0.0', publishedAt: '2026-11-06T00:00:00Z' }),
                            releaseResponse({
                                tag: 'vitest/v1.0.0',
                                publishedAt: '2026-11-05T00:00:00Z',
                            }),
                            releaseResponse({
                                tag: 'jest/v3.0.0',
                                publishedAt: '2026-11-04T00:00:00Z',
                            }),
                            releaseResponse({
                                tag: '@a/b@1.0.0',
                                publishedAt: '2026-11-03T00:00:00Z',
                            }),
                            releaseResponse({
                                tag: 'jest/v2.0.0',
                                publishedAt: '2026-11-02T00:00:00Z',
                            }),
                            releaseResponse({
                                tag: 'a-rc',
                                publishedAt: '2026-11-02T00:00:00Z',
                                prerelease: true,
                            }),
                            releaseResponse({ tag: '1.0.0', publishedAt: '2026-10-01T00:00:00Z' }),
                        ]),
                    })
                ).to.deep.equal({
                    sha,
                    status: 'ambiguousTags',
                    examples: ['@a/b@1.0.0', 'jest/v2.0.0', 'jest/v3.0.0'],
                });
            });

            test('Counts only releases tagged with the prefix', async () => {
                expect(
                    await resolve(released('pull', 7, 'v'), {
                        ...mergedPull,
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-05T00:00:00Z' }),
                            // Never compared: the fake answers 404 for it
                            releaseResponse({
                                tag: 'vitest/v0.6.0',
                                publishedAt: '2026-11-03T00:00:00Z',
                            }),
                        ]),
                        [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(
                            compareResponse('behind')
                        ),
                    })
                ).to.have.nested.property('release.tag', 'v1.1.0');
            });

            test('Matches an empty prefix to a tag starting with a digit', async () => {
                expect(
                    await resolve(released('pull', 7, ''), {
                        ...mergedPull,
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({ tag: '1.1.0', publishedAt: '2026-11-05T00:00:00Z' }),
                            releaseResponse({ tag: 'v1.0.1', publishedAt: '2026-11-03T00:00:00Z' }),
                        ]),
                        [`${repo}/compare/1.1.0...${sha}?per_page=1`]: ok(
                            compareResponse('behind')
                        ),
                    })
                ).to.have.nested.property('release.tag', '1.1.0');
            });

            test('Has no releases when none is tagged with the prefix, after reading every page', async () => {
                const page2 = `${api}/repositories/9/releases?per_page=100&page=2`;
                const fake = fakeGitHub({
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok(
                        [
                            releaseResponse({
                                tag: 'jest/v3.0.0',
                                publishedAt: '2026-11-05T00:00:00Z',
                            }),
                        ],
                        `<${page2}>; rel="next"`
                    ),
                    [page2]: ok([
                        releaseResponse({
                            tag: 'jest/v2.0.0',
                            publishedAt: '2026-10-01T00:00:00Z',
                        }),
                    ]),
                });

                const { outcome } = await resolveMarker(
                    new GitHub({ fetch: fake.fetch }),
                    { path: 'a.ts', line: 1, condition: released('pull', 7, 'v') },
                    timing
                );
                expect(outcome).to.deep.equal({ sha, status: 'noReleases', tagPrefix: 'v' });
                expect(fake.requests.map(({ url }) => url)).to.include(page2);
            });
        });

        suite('Release notes', () => {
            const mergedFix = {
                [`${repo}/pulls/7566`]: ok(
                    pullResponse({
                        number: 7566,
                        state: 'closed',
                        mergedAt: '2026-11-17T22:17:27Z',
                        sha,
                    })
                ),
            };

            test('Finds a fix cherry-picked onto a release branch by its notes', async () => {
                const fake = fakeGitHub({
                    ...mergedFix,
                    [`${repo}/releases?per_page=100`]: ok([
                        releaseResponse({
                            tag: 'v4.11.0',
                            publishedAt: '2026-11-26T09:00:00Z',
                            body: '## Features\n\n- Add a thing',
                        }),
                        // A sibling package's release from main, which contains the merge commit
                        releaseResponse({
                            tag: 'jest/v3.0.0',
                            publishedAt: '2026-11-25T09:00:00Z',
                        }),
                        releaseResponse({
                            tag: 'v4.10.3',
                            publishedAt: '2026-11-18T12:23:00Z',
                            body: '## Fixes\n\n- Faster unmapping ([PR#7566](https://github.com/owner/repo/pull/7566))',
                        }),
                        releaseResponse({ tag: 'v4.10.2', publishedAt: '2026-11-10T00:00:00Z' }),
                    ]),
                    [`${repo}/compare/jest%2Fv3.0.0...${sha}?per_page=1`]: ok(
                        compareResponse('behind')
                    ),
                });

                const { outcome } = await resolveMarker(
                    new GitHub({ fetch: fake.fetch }),
                    { path: 'a.ts', line: 1, condition: released('pull', 7566, 'v') },
                    timing
                );
                expect(outcome).to.deep.equal({
                    status: 'waiting',
                    dueAt: Temporal.Instant.from('2026-11-25T12:23:00Z'),
                    release: {
                        tag: 'v4.10.3',
                        publishedAt: Temporal.Instant.from('2026-11-18T12:23:00Z'),
                        foundBy: 'notes',
                    },
                });
                expect(fake.requests.map(({ url }) => url)).to.deep.equal([
                    `${repo}/pulls/7566`,
                    `${repo}/releases?per_page=100`,
                ]);
            });

            test('Reads a link through /issues/, in any case', async () => {
                expect(
                    await resolve(released('pull', 7566), {
                        ...mergedFix,
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({
                                tag: 'v4.10.3',
                                publishedAt: '2026-11-18T12:23:00Z',
                                body: '* faster unmapping (HTTPS://GitHub.com/Owner/Repo/issues/7566)',
                            }),
                        ]),
                    })
                ).to.have.nested.property('release.foundBy', 'notes');
            });

            test('Does not read a longer number as the pull request', async () => {
                expect(
                    await resolve(released('pull', 7566), {
                        ...mergedFix,
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({
                                tag: 'v4.10.3',
                                publishedAt: '2026-11-18T12:23:00Z',
                                body: 'https://github.com/owner/repo/pull/75660',
                            }),
                        ]),
                        [`${repo}/compare/v4.10.3...${sha}?per_page=1`]: ok(
                            compareResponse('diverged')
                        ),
                    })
                ).to.deep.equal({ status: 'unreleased', sha });
            });

            test('Does not read the link of another repository', async () => {
                expect(
                    await resolve(released('pull', 7566), {
                        ...mergedFix,
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({
                                tag: 'v4.10.3',
                                publishedAt: '2026-11-18T12:23:00Z',
                                body: 'https://github.com/owner/repository/pull/7566',
                            }),
                        ]),
                        [`${repo}/compare/v4.10.3...${sha}?per_page=1`]: ok(
                            compareResponse('diverged')
                        ),
                    })
                ).to.deep.equal({ status: 'unreleased', sha });
            });

            test('Ignores notes linking an issue, for an issue', async () => {
                expect(
                    await resolve(released('issues', 3), {
                        [`${repo}/issues/3`]: ok(issueResponse({ number: 3, state: 'closed' })),
                        [`${repo}/issues/3/timeline?per_page=100`]: ok([
                            closedEvent({ createdAt: '2026-11-01T00:00:00Z', sha }),
                        ]),
                        [`${repo}/releases?per_page=100`]: ok([
                            releaseResponse({
                                tag: 'v1.1.0',
                                publishedAt: '2026-11-02T00:00:00Z',
                                body: 'Fixes https://github.com/owner/repo/issues/3',
                            }),
                        ]),
                        [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(
                            compareResponse('diverged')
                        ),
                    })
                ).to.deep.equal({ status: 'unreleased', sha });
            });
        });

        suite('Pages of releases', () => {
            const page2 = `${api}/repositories/9/releases?per_page=100&page=2`;
            const next = `<${page2}>; rel="next"`;

            test('Stops at the page that reaches releases from before the fix', async () => {
                const fake = fakeGitHub({
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok(
                        [
                            releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-05T00:00:00Z' }),
                            releaseResponse({ tag: 'v1.0.0', publishedAt: '2026-10-01T00:00:00Z' }),
                        ],
                        next
                    ),
                    [page2]: () => {
                        throw new Error('Requested a page of releases from before the fix');
                    },
                    [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(compareResponse('behind')),
                });

                const { outcome } = await resolveMarker(
                    new GitHub({ fetch: fake.fetch }),
                    { path: 'a.ts', line: 1, condition: released('pull', 7) },
                    timing
                );
                expect(outcome).to.have.property('status', 'due');
                expect(fake.requests.map(({ url }) => url)).not.to.include(page2);
            });

            test('Reads on past releases from before the fix without the prefix', async () => {
                const page3 = `${api}/repositories/9/releases?per_page=100&page=3`;
                const fake = fakeGitHub({
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok(
                        [
                            releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-05T00:00:00Z' }),
                            releaseResponse({
                                tag: 'jest/v1.0.0',
                                publishedAt: '2026-10-02T00:00:00Z',
                            }),
                        ],
                        next
                    ),
                    [page2]: ok(
                        [releaseResponse({ tag: 'v1.0.0', publishedAt: '2026-10-01T00:00:00Z' })],
                        `<${page3}>; rel="next"`
                    ),
                    [page3]: () => {
                        throw new Error('Requested a page of releases from before the fix');
                    },
                    [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(compareResponse('behind')),
                });

                const { outcome } = await resolveMarker(
                    new GitHub({ fetch: fake.fetch }),
                    { path: 'a.ts', line: 1, condition: released('pull', 7, 'v') },
                    timing
                );
                expect(outcome).to.have.nested.property('release.tag', 'v1.1.0');
                expect(fake.requests.map(({ url }) => url))
                    .to.include(page2)
                    .and.not.include(page3);
            });

            test('Reads on past drafts and prereleases from before the fix', async () => {
                expect(
                    await resolve(released('pull', 7), {
                        ...mergedPull,
                        [`${repo}/releases?per_page=100`]: ok(
                            [
                                releaseResponse({ tag: 'v1.2.0', publishedAt: null, draft: true }),
                                releaseResponse({
                                    tag: 'v1.1.0-rc.1',
                                    publishedAt: '2026-10-01T00:00:00Z',
                                    prerelease: true,
                                }),
                            ],
                            next
                        ),
                        [page2]: ok([
                            releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-05T00:00:00Z' }),
                        ]),
                        [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(
                            compareResponse('behind')
                        ),
                    })
                ).to.have.nested.property('release.tag', 'v1.1.0');
            });
        });

        test('Is unreleased when no release contains it', async () => {
            expect(
                await resolve(released('pull', 7), {
                    ...mergedPull,
                    [`${repo}/releases?per_page=100`]: ok([
                        releaseResponse({ tag: 'v1.0.0', publishedAt: '2026-10-01T00:00:00Z' }),
                    ]),
                })
            ).to.deep.equal({ status: 'unreleased', sha });
        });
    });

    suite('Issue', () => {
        test('Is open', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(issueResponse({ number: 3, state: 'open' })),
                })
            ).to.deep.equal({ status: 'open' });
        });

        test('Is closed as not planned', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(
                        issueResponse({ number: 3, state: 'closed', stateReason: 'not_planned' })
                    ),
                })
            ).to.deep.equal({ status: 'closedNotPlanned' });
        });

        test('Counts a duplicate as not planned', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(
                        issueResponse({ number: 3, state: 'closed', stateReason: 'duplicate' })
                    ),
                })
            ).to.deep.equal({ status: 'closedNotPlanned' });
        });

        test('Follows the commit that closed it to its release', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(
                        issueResponse({ number: 3, state: 'closed', stateReason: 'completed' })
                    ),
                    [`${repo}/issues/3/timeline?per_page=100`]: ok([
                        otherEvent('labeled', '2026-10-01T00:00:00Z'),
                        closedEvent({ createdAt: '2026-11-01T00:00:00Z', sha }),
                    ]),
                    [`${repo}/releases?per_page=100`]: ok([
                        releaseResponse({ tag: 'v1.1.0', publishedAt: '2026-11-02T00:00:00Z' }),
                    ]),
                    [`${repo}/compare/v1.1.0...${sha}?per_page=1`]: ok(compareResponse('behind')),
                })
            ).to.have.property('status', 'due');
        });

        test('Reads the last time it was closed, across pages of its timeline', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(issueResponse({ number: 3, state: 'closed' })),
                    [`${repo}/issues/3/timeline?per_page=100`]: ok(
                        [
                            closedEvent({ createdAt: '2026-10-01T00:00:00Z', sha }),
                            otherEvent('reopened', '2026-10-02T00:00:00Z'),
                        ],
                        `<${api}/repositories/9/issues/3/timeline?per_page=100&page=2>; rel="next"`
                    ),
                    [`${api}/repositories/9/issues/3/timeline?per_page=100&page=2`]: ok([
                        closedEvent({ createdAt: '2026-11-01T00:00:00Z' }),
                    ]),
                })
            ).to.deep.equal({ status: 'closedNoCommit' });
        });

        test('Leaves a commit in another repository to decide by hand', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(issueResponse({ number: 3, state: 'closed' })),
                    [`${repo}/issues/3/timeline?per_page=100`]: ok([
                        closedEvent({
                            sha,
                            createdAt: '2026-11-01T00:00:00Z',
                            repository: 'owner/repo-2',
                        }),
                    ]),
                })
            ).to.deep.equal({ status: 'closedElsewhere', repository: 'owner/repo-2' });
        });

        test('Follows a commit of a repository that was renamed', async () => {
            const repository = 'new-owner/new-name';
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(
                        issueResponse({ repository, number: 3, state: 'closed' })
                    ),
                    [`${repo}/issues/3/timeline?per_page=100`]: ok([
                        closedEvent({ sha, repository, createdAt: '2026-11-01T00:00:00Z' }),
                    ]),
                    [`${repo}/releases?per_page=100`]: ok([]),
                })
            ).to.deep.equal({ status: 'noReleases', sha });
        });

        test('Has no commit without a closed event', async () => {
            expect(
                await resolve(released('issues', 3), {
                    [`${repo}/issues/3`]: ok(issueResponse({ number: 3, state: 'closed' })),
                    [`${repo}/issues/3/timeline?per_page=100`]: ok([]),
                })
            ).to.deep.equal({ status: 'closedNoCommit' });
        });

        test('Resolves a pull request given as an issue', async () => {
            expect(
                await resolve(released('issues', 7), {
                    [`${repo}/issues/7`]: ok(
                        issueResponse({ number: 7, state: 'closed', pullRequest: true })
                    ),
                    [`${repo}/pulls/7`]: ok(pullResponse({ number: 7, state: 'closed' })),
                })
            ).to.deep.equal({ status: 'closedUnmerged' });
        });
    });

    test('Turns a failed request into an outcome', async () => {
        expect(await resolve(released('pull', 7), {})).to.deep.equal({
            status: 'failed',
            error: `GitHub answered 404 for ${repo}/pulls/7`,
        });
    });
});
