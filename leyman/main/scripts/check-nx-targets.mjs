// Checks four mistakes in Nx's target configuration that Nx and nx-lifecycle both accept silently:
//
// - A key of nx.json's `targetDefaults` that lifecycle.json neither declares (a stage, `<stage>:_` or a hook) nor
//   binds to a hook. No stage depends on it, so `verify` never runs it. A command run by hand belongs in the
//   `project.json` of the project that has it.
// - An input file pattern under a path Git ignores, such as `{projectRoot}/dist/**`. Nx only hashes files Git can see,
//   so it matches nothing, and a change there never reruns the task. A dependency's build output is hashed with
//   `dependentTasksOutputFiles` instead.
// - A target with inputs, none of which is `externalDependencies`. Nx then hashes every external package of the
//   workspace, and with injected workspace packages that includes each one's files, so any edit to any of them reruns
//   the task. `"externalDependencies": []` is the way to say it uses none. An
//   `nx:noop` target is left alone: it runs nothing, so a rerun costs nothing.
// - A project whose README.md has a TypeScript block (as `@leyman/readme-typecheck` reads it), without the
//   `readme-typecheck` target that compiles it. The target itself fails on a README with none.
//
// A pattern in nx.json may apply to any project, so `{projectRoot}` there is checked against the root .gitignore. One
// in a project.json is checked against every .gitignore from the root down to it, the deepest matching rule deciding.
// Only files Git would see are read, so a project.json left under an ignored directory doesn't count.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseMarkdown, typescriptLanguages } from '@leyman/readme-typecheck';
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
 * The problems with a target's or named input's inputs.
 *
 * @param inputs - as written in nx.json or a project.json
 * @param where - names the inputs in a problem
 * @param projectRoot - what `{projectRoot}` stands for
 * @returns each problem
 */
const inputProblems = (inputs, where, projectRoot) =>
    inputs
        .map(input => (typeof input === 'string' ? input : input.fileset))
        .filter(pattern => typeof pattern === 'string' && /[\/\{]/v.test(pattern))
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
const projectFiles = files.filter(visible => path.posix.basename(visible) === 'project.json');
for (const file of projectFiles) {
    const { namedInputs: projectInputs = {}, targets = {} } = readJson(file);
    const root = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
    for (const [name, inputs] of Object.entries(projectInputs)) {
        ignoredInputs.push(...inputProblems(inputs, `${file}: namedInputs.${name}`, root));
    }
    for (const [target, { cache, executor, inputs }] of Object.entries(targets)) {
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

const visible = new Set(files);
const uncheckedReadmes = projectFiles
    .filter(file => {
        const readme = path.posix.join(path.posix.dirname(file), 'README.md');
        if (
            !visible.has(readme) ||
            Object.hasOwn(readJson(file).targets ?? {}, 'readme-typecheck')
        ) {
            return false;
        }
        try {
            return parseMarkdown(
                readFileSync(path.join(workspaceRoot, readme), 'utf8'),
                readme
            ).some(({ language }) => typescriptLanguages.has(language));
        } catch {
            // A malformed twoslash comment is for readme-typecheck to report
            return true;
        }
    })
    .map(file => `${file}: readme-typecheck`);

const sections = [
    {
        header:
            'No stage runs these target defaults. Bind each to a hook in leyman/main/lifecycle.json, or, for a command ' +
            'run by hand, move it into the project.json of the project that has it:',
        problems: unbound,
    },
    {
        header:
            "These inputs are under a path Git ignores, so Nx hashes nothing there. Hash a dependency's build with " +
            '`dependentTasksOutputFiles`, or point the input at the tracked files the task reads:',
        problems: ignoredInputs,
    },
    {
        header:
            'These targets have no `externalDependencies` input, so Nx reruns them when any external package or ' +
            'injected workspace package changes. List the packages the task runs, or `[]` when it runs none:',
        problems: everyExternal,
    },
    {
        header:
            'The README.md beside each of these has a ts block that nothing compiles. Add the target to its ' +
            'project.json, then run `nx run @leyman/main:lifecycle`:',
        problems: uncheckedReadmes,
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
