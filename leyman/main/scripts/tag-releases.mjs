// Tags each version npm holds, `<name>@<version>`, at the commit it was published from:
//   node leyman/main/scripts/tag-releases.mjs <remote>
//
// Run by the `publish` job from the checkout after `dagger api call publish`, whose output (`RESULTS`) lists each public
// package's version as `published`, `on npm`, `already published` or `failed`.
//
// - One this run published is tagged at the checked out commit.
// - One npm had already normally has its tag. Without one, the run that published it stopped before tagging it, so it
//   is tagged at the commit its provenance names, never at this one, which may be a later commit.
//
// A version whose commit can't be told that way fails the step, once every other one is tagged, to be tagged by hand.
// So does one npm refused. The tags pushed are the step's `tags` output, for the GitHub release.
//
// Has no dependencies, because it runs with no `node_modules`.

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const {
    GITHUB_OUTPUT: outputFile,
    GITHUB_REF: ref,
    GITHUB_REPOSITORY: repositoryName,
    GITHUB_SERVER_URL: serverUrl,
    GITHUB_WORKFLOW_REF: workflowRef,
    NPM_REGISTRY_URL: registryUrl = 'https://registry.npmjs.org',
    RESULTS: results,
} = process.env;
const [remote] = process.argv.slice(2);

const repository = `${serverUrl}/${repositoryName}`;
// `<owner>/<repo>/<path>@<ref>`
const workflowPath = workflowRef.slice(repositoryName.length + 1).split('@', 1)[0];

const mainRef = 'refs/heads/main';
// Where the full history is fetched to, apart from the refs the checkout made
const historyOf = { branch: 'refs/tag-releases/branch', main: 'refs/tag-releases/main' };

const decoder = new TextDecoder();
const registryTimeoutMs = 30_000;
const notFound = 404;

const tryGit = (...args) =>
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the checkout's own Git, in a script run by CI
    spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const git = (...args) => {
    const { status, stdout } = tryGit(...args);
    if (status !== 0) {
        // Not its arguments, as the remote holds a token
        throw new Error(`git ${args[0]} failed`);
    }
    return stdout.trim();
};

const lines = results.split('\n');
const versionsListedAs = state =>
    lines.filter(line => line.startsWith(`${state} `)).map(line => line.slice(state.length + 1));

const fetchHistory = () => {
    const isShallow = git('rev-parse', '--is-shallow-repository') === 'true';
    git(
        'fetch',
        '--quiet',
        '--no-tags',
        ...(isShallow ? ['--unshallow'] : []),
        remote,
        `+${mainRef}:${historyOf.main}`,
        `+${ref}:${historyOf.branch}`
    );
};

const nameAndVersion = tag => {
    const at = tag.lastIndexOf('@');
    return { name: tag.slice(0, at), version: tag.slice(at + 1) };
};

/**
 * Whether a release branch only carries a version from main: it had that version where it left main, so main's runs tag
 * it.
 *
 * @param tag - `<name>@<version>`
 * @returns false on main itself
 */
const isCarriedFromMain = tag => {
    if (ref === mainRef) {
        return false;
    }
    const { name, version } = nameAndVersion(tag);
    const base = git('merge-base', historyOf.main, historyOf.branch);
    // Lists `<commit>:<file>`, and exits with 1 for no match
    const { stdout } = tryGit(
        'grep',
        '--files-with-matches',
        '--fixed-strings',
        `"name": "${name}"`,
        base,
        '--',
        ':(glob)**/package.json'
    );
    return stdout
        .split('\n')
        .filter(file => file !== '')
        .map(file => JSON.parse(git('show', file)))
        .some(manifest => manifest.name === name && manifest.version === version);
};

/**
 * What a version's provenance says it was built from (https://slsa.dev/spec/v1.0/provenance, with the fields of
 * https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1).
 *
 * It is taken at the registry's word, over TLS: nothing here checks its signature, which would take a Sigstore client.
 * A false one could only put a tag on another commit of the branch being released, as any other commit is refused.
 *
 * @param tag - `<name>@<version>`
 * @returns the workflow that published it, and the commit it ran on
 * @rejects {Error} when npm has none, or can't be asked
 */
const provenanceOf = async tag => {
    const { name, version } = nameAndVersion(tag);
    const response = await fetch(
        `${registryUrl}/-/npm/v1/attestations/${encodeURIComponent(name)}@${version}`,
        { signal: AbortSignal.timeout(registryTimeoutMs) }
    );
    if (!response.ok && response.status !== notFound) {
        throw new Error(`npm answered ${response.status} for its provenance`);
    }
    const { attestations = [] } = await response.json();
    const provenance = attestations.find(
        ({ predicateType }) => predicateType === 'https://slsa.dev/provenance/v1'
    );
    if (!provenance) {
        throw new Error('npm has no provenance for it');
    }
    const payload = decoder.decode(Uint8Array.fromBase64(provenance.bundle.dsseEnvelope.payload));
    const { externalParameters, resolvedDependencies } =
        JSON.parse(payload).predicate.buildDefinition;
    const { workflow } = externalParameters;
    const source = resolvedDependencies.find(
        ({ uri }) => uri === `git+${workflow.repository}@${workflow.ref}`
    );
    return { workflow, commit: source?.digest.gitCommit };
};

/**
 * The tag to push for a version another run published, with its commit.
 *
 * @param tag - `<name>@<version>`
 * @returns none for a version that is another branch's to tag
 * @rejects {Error} when its provenance doesn't lead to a commit of the branch being released
 */
const lateTag = async tag => {
    if (isCarriedFromMain(tag)) {
        console.log(`::notice::${tag} has no tag, and is main's to tag`);
        return [];
    }
    const { workflow, commit } = await provenanceOf(tag);
    if (workflow.repository !== repository || workflow.path !== workflowPath) {
        throw new Error(`${workflow.path} of ${workflow.repository} published it`);
    }
    if (workflow.ref !== ref) {
        console.log(`::notice::${tag} has no tag, and was published from ${workflow.ref}`);
        return [];
    }
    if (!/^[\da-f]{40}$/v.test(commit)) {
        throw new Error('its provenance names no commit');
    }
    if (tryGit('merge-base', '--is-ancestor', commit, historyOf.branch).status !== 0) {
        throw new Error(`its provenance names ${commit}, which isn't in the history of ${ref}`);
    }
    return [{ commit, tag }];
};

const pushed = [];
// All or none, so a version is never tagged without being in the `tags` output
const push = releases => {
    if (releases.length === 0) {
        return;
    }
    git(
        'push',
        '--quiet',
        '--atomic',
        remote,
        ...releases.map(({ commit, tag }) => `${commit}:refs/tags/${tag}`)
    );
    for (const { commit, tag } of releases) {
        pushed.push(tag);
        console.log(`tagged ${tag} at ${commit}`);
    }
};

const problems = lines.filter(line => line.startsWith('failed '));

try {
    const head = git('rev-parse', 'HEAD');
    push(versionsListedAs('published').map(tag => ({ commit: head, tag })));

    const tagged = new Set(
        git('ls-remote', '--tags', remote)
            .split('\n')
            .map(line => line.replace(/^.*\trefs\/tags\//v, ''))
    );
    const untagged = [
        ...versionsListedAs('on npm'),
        ...versionsListedAs('already published'),
    ].filter(tag => !tagged.has(tag));

    if (untagged.length > 0) {
        fetchHistory();
        const late = [];
        for (const tag of untagged) {
            try {
                late.push(...(await lateTag(tag)));
            } catch (error) {
                problems.push(
                    `${tag} is on npm without a tag, and has to be tagged by hand: ${error.message}. If it was published minutes ago, rerun this job first, as npm may not serve its provenance yet`
                );
            }
        }
        push(late);
    }
} finally {
    if (outputFile !== undefined) {
        appendFileSync(outputFile, `tags=${pushed.join(' ')}\n`);
    }
}

if (problems.length > 0) {
    for (const problem of problems) {
        console.log(`::error::${problem}`);
    }
    process.exitCode = 1;
}
