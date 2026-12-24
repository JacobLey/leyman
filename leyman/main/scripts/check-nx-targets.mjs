// Checks mistakes in Nx's target configuration that Nx and nx-lifecycle both accept silently:
//
// - A key of nx.json's `targetDefaults` that lifecycle.json neither declares (a stage, `<stage>:_` or a hook) nor
//   binds to a hook. No stage depends on it, so `verify` never runs it. A command run by hand belongs in the
//   `project.json` of the project that has it.
// - A binding in lifecycle.json for a target nx.json's `targetDefaults` lacks: one renamed or removed there only.
// - An input file pattern under a path Git ignores, such as `{projectRoot}/dist/**`. Nx only hashes files Git can see,
//   so it matches nothing, and a change there never reruns the task. A dependency's build output is hashed with
//   `dependentTasksOutputFiles` instead.
// - A parenthesis in a file pattern with none of `?*+@!` before it, such as `*.(c|m)?js`. Nx's globs take it literally,
//   so the pattern matches nothing. `*.?(c|m)js` and `*.{js,cjs,mjs}` are the ways to write it.
// - A target with inputs, none of which is `externalDependencies`. Nx then hashes every external package of the
//   workspace, and with injected workspace packages that includes each one's files, so any edit to any of them reruns
//   the task. `"externalDependencies": []` is the way to say it uses none. An
//   `nx:noop` target is left alone: it runs nothing, so a rerun costs nothing.
// - A project whose README.md or UPGRADING.md has a TypeScript block (as `@leyman/readme-typecheck` reads it), without
//   the `readme-typecheck` target that compiles it. The target itself fails when neither has one.
// fork-manifest:repo-only
// - An input file pattern that matches no file, in any project where it may apply to any. Something it named was moved,
//   or never there, and a change to it reruns nothing. Not in a fork, which has yet to add what many patterns are for,
//   nor in the source Dagger tests, which leaves files out.
// fork-manifest:end
//
// A pattern in nx.json may apply to any project, so `{projectRoot}` there is checked against the root .gitignore. One
// in a project.json is checked against every .gitignore from the root down to it, the deepest matching rule deciding.
// Only files Git would see are read, so a project.json left under an ignored directory doesn't count.

import { readFileSync } from 'node:fs';
import path from 'node:path';
// fork-manifest:repo-only
import { matchGlobPaths } from 'nx/src/native/index.js';
// fork-manifest:end
import { packageDocuments, parseMarkdown, typescriptLanguages } from '@leyman/readme-typecheck';
import { visibleFiles } from './visible-files.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const readJson = file => JSON.parse(readFileSync(path.join(workspaceRoot, file), 'utf8'));
const { files, isIgnored } = visibleFiles(workspaceRoot);

const { namedInputs = {}, targetDefaults = {} } = readJson('nx.json');
const { bindings = {}, stages = {} } = readJson('leyman/main/lifecycle.json');

const lifecycleTargets = new Set(Object.keys(bindings));
for (const [stage, { hooks = [] }] of Object.entries(stages)) {
    for (const target of [stage, `${stage}:_`, ...hooks.map(hook => `${stage}:${hook}`)]) {
        lifecycleTargets.add(target);
    }
}

const unbound = Object.keys(targetDefaults)
    .filter(key => !lifecycleTargets.has(key))
    .map(target => `nx.json: targetDefaults has ${target}`);

const danglingBindings = Object.keys(bindings)
    .filter(target => !Object.hasOwn(targetDefaults, target))
    .map(target => `leyman/main/lifecycle.json: bindings has ${target}`);

// Stands in for `{projectRoot}` in nx.json, where it may be any project
const anyProject = 'any-project';

/**
 * The directories, from the workspace root, that a file pattern's matches are all inside: each directory before its
 * first glob character, so `{projectRoot}/dist/**` gives the project's root and its `dist/`.
 *
 * @param pattern - a file input, without a leading `^`
 * @param projectRoot - what `{projectRoot}` stands for
 * @returns each directory
 */
const fixedDirectories = (pattern, projectRoot) => {
    const resolved = pattern
        .replaceAll('{workspaceRoot}/', '')
        .replaceAll('{projectRoot}/', () => (projectRoot ? `${projectRoot}/` : ''));
    const fixed = resolved.slice(0, resolved.search(/[!\(*?\[\{]|$/v));
    const parts = fixed.split('/').slice(0, -1);
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

/**
 * The file patterns among a target's or named input's inputs, each `^` and `!` still in front.
 *
 * @param inputs - as written in nx.json or a project.json
 * @returns each pattern, without the named inputs
 */
const filePatterns = inputs =>
    inputs
        .map(input => (typeof input === 'string' ? input : input.fileset))
        .filter(pattern => typeof pattern === 'string' && /[\/\{]/v.test(pattern));

/**
 * The problems with a target's or named input's inputs.
 *
 * @param inputs - as written in nx.json or a project.json
 * @param where - names the inputs in a problem
 * @param projectRoot - what `{projectRoot}` stands for
 * @returns each problem
 */
const inputProblems = (inputs, where, projectRoot) =>
    filePatterns(inputs)
        .filter(pattern => !pattern.startsWith('!'))
        .map(pattern => {
            const isDependencies = pattern.startsWith('^');
            const root = isDependencies ? anyProject : projectRoot;
            const ignored = fixedDirectories(pattern.replace(/^\^/v, ''), root)
                .find(directory => isIgnored(directory, true))
                ?.replace(anyProject, '{projectRoot}');
            return ignored && `${where}: ${pattern} is under ${ignored}/`;
        })
        .filter(problem => problem !== undefined);

/**
 * The file patterns that hold a parenthesis Nx takes literally.
 *
 * @param target - a target's configuration, or `{ inputs }` for a named input
 * @param target.inputs - its inputs, when it has any
 * @param target.outputs - its outputs, when it has any
 * @param where - names the target in a problem
 * @returns each problem
 */
const parenthesisProblems = ({ inputs = [], outputs = [] }, where) =>
    [
        ...filePatterns(inputs),
        ...inputs.map(input => input.dependentTasksOutputFiles).filter(Boolean),
        ...outputs,
    ]
        .filter(pattern => /(?<![!*+?@])\(/v.test(pattern))
        .map(pattern => `${where}: ${pattern}`);

/**
 * Whether a target's inputs say which external packages it uses, directly or through a named input.
 *
 * A `^` input doesn't count: it is resolved in the dependencies, and says nothing of the target's own packages.
 *
 * @param inputs - the target's inputs
 * @param named - the named inputs its project sees
 * @returns true if any is `externalDependencies`
 */
const namesExternals = (inputs, named) =>
    inputs.some(input =>
        typeof input === 'string'
            ? Object.hasOwn(named, input) && namesExternals(named[input], named)
            : Object.hasOwn(input, 'externalDependencies')
    );

/**
 * A project's inputs for a target, with Nx's spread (`"..."`) replaced by the inputs of the target's defaults.
 *
 * @param inputs - as written in a project.json
 * @param target - the target's name
 * @returns the inputs Nx hashes
 */
const spreadDefaults = (inputs, target) =>
    inputs.flatMap(input => (input === '...' ? (targetDefaults[target]?.inputs ?? []) : [input]));

/**
 * Whether a target would run again for every external package: it is cached or has inputs, and none names its
 * externals.
 *
 * @param target - a target's configuration
 * @param target.cache - whether Nx caches it
 * @param target.executor - what runs it
 * @param target.inputs - its inputs, when it has any
 * @param named - the named inputs its project sees
 * @returns true if it would
 */
const doesHashEveryExternal = ({ cache = false, executor, inputs }, named) =>
    executor !== 'nx:noop' &&
    (cache || inputs !== undefined) &&
    !namesExternals(inputs ?? [], named);

const everyExternal = Object.entries(targetDefaults)
    .filter(([, target]) => doesHashEveryExternal(target, namedInputs))
    .map(([target]) => `nx.json: targetDefaults.${target}`);

const ignoredInputs = [
    ...Object.entries(namedInputs).flatMap(([name, inputs]) =>
        inputProblems(inputs, `nx.json: namedInputs.${name}`, anyProject)
    ),
    ...Object.entries(targetDefaults).flatMap(([target, { inputs = [] }]) =>
        inputProblems(inputs, `nx.json: targetDefaults.${target}`, anyProject)
    ),
];
const literalParentheses = [
    ...Object.entries(namedInputs).flatMap(([name, inputs]) =>
        parenthesisProblems({ inputs }, `nx.json: namedInputs.${name}`)
    ),
    ...Object.entries(targetDefaults).flatMap(([name, target]) =>
        parenthesisProblems(target, `nx.json: targetDefaults.${name}`)
    ),
];
const projectFiles = files.filter(visible => path.posix.basename(visible) === 'project.json');
for (const file of projectFiles) {
    const { namedInputs: projectInputs = {}, targets = {} } = readJson(file);
    const root = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
    for (const [name, inputs] of Object.entries(projectInputs)) {
        ignoredInputs.push(...inputProblems(inputs, `${file}: namedInputs.${name}`, root));
        literalParentheses.push(...parenthesisProblems({ inputs }, `${file}: namedInputs.${name}`));
    }
    for (const [target, { cache, executor, inputs, outputs }] of Object.entries(targets)) {
        literalParentheses.push(...parenthesisProblems({ inputs, outputs }, `${file}: ${target}`));
        ignoredInputs.push(...inputProblems(inputs ?? [], `${file}: ${target}`, root));
        // Without inputs of its own, a target has its defaults', checked above
        const own = inputs && spreadDefaults(inputs, target);
        if (
            (own !== undefined || targetDefaults[target] === undefined) &&
            doesHashEveryExternal(
                { cache, executor, inputs: own },
                { ...namedInputs, ...projectInputs }
            )
        ) {
            everyExternal.push(`${file}: ${target}`);
        }
    }
}

// fork-manifest:repo-only
// Patterns for files there may be none of yet, each with why it stays
const awaitedPatterns = new Map([
    ['{workspaceRoot}/go.work', 'Go reads it from any parent directory as soon as there is one'],
    ['{workspaceRoot}/go.work.sum', 'Goes with `go.work`'],
    ['{workspaceRoot}/.changeset/*.md', 'A release uses up every changeset'],
    [
        '{workspaceRoot}/.claude/**/*',
        'Nx skips links, all `.claude` has now, but check-fork-manifest must see a file added there',
    ],
]);

/**
 * The input file patterns that match no file. One in nx.json may match in any project, one in a project.json only in
 * its own.
 *
 * @returns each problem
 */
const deadPatterns = () => {
    const roots = new Set(projectFiles.map(file => path.posix.dirname(file)));
    // What `{projectRoot}/` may be followed by: each file's path from every project it is in
    const inProjects = files.flatMap(file => {
        const parts = file.split('/');
        return parts
            .keys()
            .filter(depth => roots.has(parts.slice(0, depth).join('/') || '.'))
            .map(depth => parts.slice(depth).join('/'))
            .toArray();
    });
    const doesMatch = (pattern, root) => {
        const isAnyProject = root === null || pattern.startsWith('^');
        const glob = pattern.replace(/^[!^]+/v, '');
        const paths = isAnyProject && glob.startsWith('{projectRoot}/') ? inProjects : files;
        const projectPrefix = isAnyProject || root === '.' ? '' : `${root}/`;
        const resolved = glob
            .replace('{workspaceRoot}/', '')
            .replace('{projectRoot}/', () => projectPrefix);
        return matchGlobPaths([resolved], paths).some(Boolean);
    };
    const problemsIn = ({ namedInputs: named = {}, targets = {} }, where, root) =>
        [
            ...Object.entries(named).map(([name, inputs]) => [`namedInputs.${name}`, inputs]),
            ...Object.entries(targets).map(([name, { inputs = [] }]) => [name, inputs]),
        ].flatMap(([name, inputs]) =>
            filePatterns(inputs)
                .filter(pattern => !awaitedPatterns.has(pattern) && !doesMatch(pattern, root))
                .map(pattern => `${where}: ${name}: ${pattern}`)
        );
    return [
        ...problemsIn({ namedInputs, targets: targetDefaults }, 'nx.json', null),
        ...projectFiles.flatMap(file => problemsIn(readJson(file), file, path.posix.dirname(file))),
    ];
};
// fork-manifest:end

const visible = new Set(files);
const hasTypescript = document => {
    try {
        return parseMarkdown(
            readFileSync(path.join(workspaceRoot, document), 'utf8'),
            document
        ).some(({ language }) => typescriptLanguages.has(language));
    } catch {
        // A malformed twoslash comment is for readme-typecheck to report
        return true;
    }
};
const uncheckedDocuments = projectFiles
    .filter(file => !Object.hasOwn(readJson(file).targets ?? {}, 'readme-typecheck'))
    .flatMap(file =>
        packageDocuments
            .filter(name => {
                const document = path.posix.join(path.posix.dirname(file), name);
                return visible.has(document) && hasTypescript(document);
            })
            .map(name => `${file}: readme-typecheck, for ${name}`)
    );

const sections = [
    {
        header:
            'No stage runs these target defaults. Bind each to a hook in leyman/main/lifecycle.json, or, for a command ' +
            'run by hand, move it into the project.json of the project that has it:',
        problems: unbound,
    },
    {
        header: "nx.json's `targetDefaults` has none of these. Add the target there, or remove its binding:",
        problems: danglingBindings,
    },
    {
        header:
            "These inputs are under a path Git ignores, so Nx hashes nothing there. Hash a dependency's build with " +
            '`dependentTasksOutputFiles`, or point the input at the tracked files the task reads:',
        problems: ignoredInputs,
    },
    {
        header:
            "Nx's globs take these parentheses literally, so the patterns match nothing. Write `?(c|m)` or " +
            '`{js,cjs,mjs}`:',
        problems: literalParentheses,
    },
    // fork-manifest:repo-only
    {
        header:
            'No file matches these inputs, so nothing they were written for reruns the task. Fix the pattern, or ' +
            'remove it:',
        // Dagger tests a source without some directories (`New` in `dagger/main.go`), `.devcontainer` among them
        problems: files.some(file => file.startsWith('.devcontainer/')) ? deadPatterns() : [],
    },
    // fork-manifest:end
    {
        header:
            'These targets have no `externalDependencies` input, so Nx reruns them when any external package or ' +
            'injected workspace package changes. List the packages the task runs, or `[]` when it runs none:',
        problems: everyExternal,
    },
    {
        header:
            'The file named beside each of these has a ts block that nothing compiles. Add the target to the ' +
            'project.json, then run `nx run @leyman/main:lifecycle`:',
        problems: uncheckedDocuments,
    },
].filter(({ problems }) => problems.length > 0);

if (sections.length > 0) {
    console.error(
        sections
            .map(({ header, problems }) =>
                [header, ...problems.map(problem => `  ${problem}`)].join('\n')
            )
            .join('\n\n')
    );
    process.exitCode = 1;
}
