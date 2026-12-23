import type { GitHub } from './github.js';
import type { Marker, ReleasedCondition } from './marker.js';

/**
 * The first release containing the fix.
 */
export interface Release {
    readonly tag: string;
    readonly publishedAt: Temporal.Instant;
    /**
     * How the release was found to contain the fix:
     *
     * - `ancestor`: the fix is an ancestor of its tag.
     * - `notes`: its release notes link the pull request, as when the fix was cherry-picked onto a release branch.
     */
    readonly foundBy: 'ancestor' | 'notes';
}

/**
 * What a marker's condition comes to, now:
 *
 * - `due`: drop the workaround. The date has come, or the fix's release is old enough.
 * - `waiting`: due later, on the date or once the fix's release is old enough.
 * - `unreleased`: fixed upstream, in no release yet.
 * - `open`: upstream is still open.
 * - `noReleases`: fixed upstream, in a repository with no GitHub Releases to tell when it ships, or none tagged with
 *   the marker's prefix.
 * - `ambiguousTags`: fixed upstream, but the marker names no tag prefix and the repository's releases aren't all
 *   tagged `<version>` or `v<version>`, so the first release containing the fix may be another package's.
 * - `closedUnmerged`: the pull request was closed without merging.
 * - `closedNotPlanned`: the issue was closed as not planned, or as a duplicate.
 * - `closedNoCommit`: the issue was closed with no commit named, by hand or by merging a pull request.
 * - `closedElsewhere`: the issue was closed by a commit in another repository, whose releases may not be the ones to
 *   follow.
 * - `failed`: a request to GitHub failed.
 */
export type Outcome =
    | {
          readonly status: 'ambiguousTags';
          readonly sha: string;
          /**
           * Distinct tags that aren't plain, sorted, at most 3.
           */
          readonly examples: readonly string[];
      }
    | { readonly status: 'closedElsewhere'; readonly repository: string }
    | { readonly status: 'closedNoCommit' | 'closedNotPlanned' | 'closedUnmerged' }
    | { readonly status: 'due'; readonly release?: Release }
    | { readonly status: 'failed'; readonly error: string }
    | { readonly status: 'noReleases'; readonly sha: string; readonly tagPrefix?: string }
    | { readonly status: 'open' }
    | { readonly status: 'unreleased'; readonly sha: string }
    | { readonly status: 'waiting'; readonly dueAt: Temporal.Instant; readonly release?: Release };

export type Resolved = Marker & { readonly outcome: Outcome };

/**
 * How old a release must be, and when it is now.
 */
export interface Timing {
    readonly minAge: Temporal.Duration;
    readonly now: Temporal.Instant;
}

// Where `<owner>/<repo>` is among the parts of an API URL
const repositoryStart = 4;
const repositoryEnd = 6;

interface PullResponse {
    readonly state: 'closed' | 'open';
    readonly merged_at: string | null;
    readonly merge_commit_sha: string | null;
}

interface IssueResponse {
    readonly state: 'closed' | 'open';
    readonly state_reason: string | null;
    readonly pull_request?: unknown;
    /**
     * API URL of the repository the issue is in now, `https://api.github.com/repos/<owner>/<repo>`.
     */
    readonly repository_url: string;
}

interface TimelineEvent {
    readonly event: string;
    readonly commit_id?: string | null;
    /**
     * API URL of the commit, `https://api.github.com/repos/<owner>/<repo>/commits/<sha>`, in whichever repository it is.
     */
    readonly commit_url?: string | null;
    readonly created_at?: string;
}

interface ReleaseResponse {
    readonly tag_name: string;
    readonly draft: boolean;
    readonly prerelease: boolean;
    readonly published_at: string | null;
    /**
     * The release notes, as Markdown: https://docs.github.com/en/rest/releases/releases
     */
    readonly body: string | null;
}

interface CompareResponse {
    readonly status: 'ahead' | 'behind' | 'diverged' | 'identical';
}

interface Fix {
    readonly sha: string;
    /**
     * When it was merged or closed the issue. No release before then can contain it.
     */
    readonly at: Temporal.Instant;
    /**
     * Whether it is a pull request's merge commit, rather than the commit that closed an issue. Only a pull request
     * can be found through release notes.
     */
    readonly isMerge: boolean;
}

type FixOutcome =
    | Extract<
          Outcome,
          {
              readonly status:
                  | 'closedElsewhere'
                  | 'closedNoCommit'
                  | 'closedNotPlanned'
                  | 'closedUnmerged'
                  | 'open';
          }
      >
    | { readonly status: 'fixed'; readonly fix: Fix };

/**
 * The repository of an API URL. GitHub writes the current name in every URL it answers with, so two of them compare
 * even when the marker has an old name.
 *
 * @param url - `https://api.github.com/repos/<owner>/<repo>`, and anything under it
 * @returns `<owner>/<repo>`
 */
const repositoryOf = (url: string): string =>
    url.split('/').slice(repositoryStart, repositoryEnd).join('/');

const repoPath = ({ owner, repo }: ReleasedCondition): string => `/repos/${owner}/${repo}`;

const maxExamples = 3;

/**
 * Whether release notes link a pull request. release-please links pull requests through `/issues/`, which GitHub
 * redirects to the pull request, so both paths count. GitHub's URLs are case-insensitive, and a longer number
 * (`/pull/75660` for 7566) is another pull request.
 *
 * @param body - a release's notes
 * @param condition - the pull request
 * @returns whether the notes link it
 */
const hasPullLink = (body: string | null, { owner, repo, number }: ReleasedCondition): boolean => {
    const repoUrl = RegExp.escape(`https://github.com/${owner}/${repo}/`);
    const link = new RegExp(String.raw`${repoUrl}(?:pull|issues)/${number}(?!\d)`, 'iv');
    return link.test(body ?? '');
};

/**
 * Whether a tag is the prefix then a version: the prefix, then a digit. `tagged v*` matches `v4.10.3`, not
 * `vitest/v0.6.0`.
 *
 * @param tag - a release's tag
 * @param prefix - from `tagged <prefix>*`
 * @returns whether the tag matches
 */
const isTagged = (tag: string, prefix: string): boolean =>
    tag.startsWith(prefix) && /^\d/v.test(tag.slice(prefix.length));

/**
 * A plain tag is a version, or `v` then a version, as a repository releasing one package tags it.
 *
 * @param tag - a release's tag
 * @returns whether the tag is plain
 */
const isPlain = (tag: string): boolean => isTagged(tag, '') || isTagged(tag, 'v');

const resolvePull = async (github: GitHub, condition: ReleasedCondition): Promise<FixOutcome> => {
    const pull = await github.get<PullResponse>(`${repoPath(condition)}/pulls/${condition.number}`);
    if (pull.merged_at !== null) {
        return {
            status: 'fixed',
            fix: {
                sha: pull.merge_commit_sha!,
                at: Temporal.Instant.from(pull.merged_at),
                isMerge: true,
            },
        };
    }
    return { status: pull.state === 'open' ? 'open' : 'closedUnmerged' };
};

/**
 * An issue is fixed by the commit its last `closed` event names. GitHub names none when the issue was closed by hand,
 * or by merging a pull request, so the marker should name that pull request instead. Cross-references are never
 * guessed from. A commit can close an issue in another repository (`Fixes owner/repo#123`), which says nothing of the
 * issue's own releases.
 *
 * @param github - client
 * @param condition - an issue URL, which GitHub also answers for a pull request
 * @returns the fix, or why there is none
 */
const resolveIssue = async (github: GitHub, condition: ReleasedCondition): Promise<FixOutcome> => {
    const path = `${repoPath(condition)}/issues/${condition.number}`;
    const issue = await github.get<IssueResponse>(path);
    if (issue.pull_request !== undefined) {
        return resolvePull(github, condition);
    }
    if (issue.state === 'open') {
        return { status: 'open' };
    }
    if (issue.state_reason === 'not_planned' || issue.state_reason === 'duplicate') {
        return { status: 'closedNotPlanned' };
    }

    const timeline = await github.getAll<TimelineEvent>(`${path}/timeline?per_page=100`);
    const closed = timeline.findLast(({ event }) => event === 'closed');
    if (typeof closed?.commit_id !== 'string') {
        return { status: 'closedNoCommit' };
    }
    const repository = repositoryOf(closed.commit_url!);
    if (repository !== repositoryOf(issue.repository_url)) {
        return { status: 'closedElsewhere', repository };
    }
    return {
        status: 'fixed',
        fix: {
            sha: closed.commit_id,
            at: Temporal.Instant.from(closed.created_at!),
            isMerge: false,
        },
    };
};

/**
 * Finds the first release containing the fix: of the releases that count published after it, oldest first, the first
 * whose notes link the pull request or whose tag the fix is an ancestor of. A release counts when it is neither a
 * draft nor a prerelease and, when the marker names a tag prefix, its tag matches it.
 *
 * A fix cherry-picked onto a release branch is a different commit, so no tag there has the fix as an ancestor, and
 * only the notes tell. Only a pull request's link counts: notes that mention an issue don't say its fix shipped.
 *
 * A marker without a prefix can only be followed in a repository whose releases are all plain, since otherwise the
 * first release containing the fix may be a sibling package's, released from the same branch.
 *
 * @param github - client
 * @param condition - the repository, and the tag prefix if any
 * @param fix - the commit
 * @returns the release, or why there is none
 */
const findRelease = async (
    github: GitHub,
    condition: ReleasedCondition,
    fix: Fix
): Promise<
    Extract<Outcome, { readonly status: 'ambiguousTags' | 'noReleases' | 'unreleased' }> | Release
> => {
    const { tagPrefix } = condition;
    const isRelease = ({ draft, prerelease }: ReleaseResponse): boolean => !draft && !prerelease;
    const isCounted = (release: ReleaseResponse): boolean =>
        isRelease(release) && (tagPrefix === undefined || isTagged(release.tag_name, tagPrefix));
    // GitHub lists releases newest first, so once a page holds a release that counts published before the fix, no
    // later page holds one published after it: https://docs.github.com/en/rest/releases/releases#list-releases
    const listed = await github.getAll<ReleaseResponse>(
        `${repoPath(condition)}/releases?per_page=100`,
        page =>
            page.some(
                release =>
                    isCounted(release) &&
                    Temporal.Instant.compare(Temporal.Instant.from(release.published_at!), fix.at) <
                        0
            )
    );
    const releases = listed.filter(release => isCounted(release));
    if (releases.length === 0) {
        return {
            status: 'noReleases',
            sha: fix.sha,
            ...(tagPrefix !== undefined && { tagPrefix }),
        };
    }
    if (tagPrefix === undefined) {
        const examples = [
            ...new Set(releases.map(release => release.tag_name).filter(tag => !isPlain(tag))),
        ].toSorted((a, b) => Number(a > b) - Number(a < b));
        if (examples.length > 0) {
            return {
                status: 'ambiguousTags',
                sha: fix.sha,
                examples: examples.slice(0, maxExamples),
            };
        }
    }

    const candidates = releases
        .map(release => ({
            tag: release.tag_name,
            publishedAt: Temporal.Instant.from(release.published_at!),
            body: release.body,
        }))
        .filter(({ publishedAt }) => Temporal.Instant.compare(publishedAt, fix.at) >= 0)
        .toSorted(
            (a, b) =>
                Temporal.Instant.compare(a.publishedAt, b.publishedAt) ||
                Number(a.tag > b.tag) - Number(a.tag < b.tag)
        );

    for (const { tag, publishedAt, body } of candidates) {
        // Oldest first, stopping at the first that contains the fix. The notes are read first, as they cost no request
        if (fix.isMerge && hasPullLink(body, condition)) {
            return { tag, publishedAt, foundBy: 'notes' };
        }
        const { status } = await github.get<CompareResponse>(
            `${repoPath(condition)}/compare/${encodeURIComponent(tag)}...${fix.sha}?per_page=1`
        );
        // The fix is behind the tag (or is the tag's commit), so the tag contains it
        if (status === 'behind' || status === 'identical') {
            return { tag, publishedAt, foundBy: 'ancestor' };
        }
    }
    return { status: 'unreleased', sha: fix.sha };
};

const resolveReleased = async (
    github: GitHub,
    condition: ReleasedCondition,
    { minAge, now }: Timing
): Promise<Outcome> => {
    const fixed = await (condition.type === 'pull'
        ? resolvePull(github, condition)
        : resolveIssue(github, condition));
    if (fixed.status !== 'fixed') {
        return fixed;
    }

    const release = await findRelease(github, condition, fixed.fix);
    if ('status' in release) {
        return release;
    }
    const dueAt = release.publishedAt.add(minAge);
    return Temporal.Instant.compare(dueAt, now) <= 0
        ? { status: 'due', release }
        : { status: 'waiting', dueAt, release };
};

/**
 * Resolves what a marker's condition comes to now.
 *
 * @param github - client, shared by every marker of a run
 * @param marker - where it is, and its condition
 * @param timing - how old a release must be, and when it is now
 * @returns the marker, with its outcome. A failed request is an outcome too, so one marker never hides the others
 */
export const resolveMarker = async (
    github: GitHub,
    marker: Marker,
    timing: Timing
): Promise<Resolved> => {
    const { condition } = marker;
    if (condition.kind === 'date') {
        const dueAt = Temporal.PlainDate.from(condition.date).toZonedDateTime('UTC').toInstant();
        return {
            ...marker,
            outcome:
                Temporal.Instant.compare(dueAt, timing.now) <= 0
                    ? { status: 'due' }
                    : { status: 'waiting', dueAt },
        };
    }

    try {
        return { ...marker, outcome: await resolveReleased(github, condition, timing) };
    } catch (error) {
        return { ...marker, outcome: { status: 'failed', error: (error as Error).message } };
    }
};
