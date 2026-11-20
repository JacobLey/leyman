// Checks two mistakes in Nx's target configuration that Nx and nx-lifecycle both accept silently:
//
// - A key of nx.json's `targetDefaults` that lifecycle.json neither declares (a stage, `<stage>:_` or a hook) nor
//   binds to a hook. No stage depends on it, so `verify` never runs it. A command run by hand belongs in the
//   `project.json` of the project that has it. A key naming an executor (`<package>:<executor>`, of a package Nx can
//   load) isn't a target: Nx applies it to every target run with that executor, so it isn't checked here.
// - An input file pattern under a path Git ignores, such as `{projectRoot}/dist/**`. Nx only hashes files Git can see,
//   so it matches nothing, and a change there never reruns the task. A dependency's build output is hashed with
//   `dependentTasksOutputFiles` instead.
//
// A pattern in nx.json may apply to any project, so `{projectRoot}` there is checked against the root .gitignore. One
// in a project.json is checked against every .gitignore from the root down to it, the deepest matching rule deciding.
// Only files Git would see are read, so a project.json left under an ignored directory doesn't count.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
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

/**
 * Whether a `targetDefaults` key names an executor: `<package>:<executor>`, where Nx can load the package (from
 * `.nx/installation`, where it looks first).
 *
 * @param key - a key of `targetDefaults`
 * @returns true if it names an executor
 */
const isExecutor = key => {
    const separator = key.lastIndexOf(':');
    const packageName = key.slice(0, Math.max(0, separator));
    return (
        separator > 0 &&
        existsSync(
            path.join(workspaceRoot, '.nx/installation/node_modules', packageName, 'package.json')
        )
    );
};

const unbound = Object.keys(targetDefaults)
    .filter(key => !lifecycleTargets.has(key) && !isExecutor(key))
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
    for (const [target, { inputs = [] }] of Object.entries(targets)) {
        ignoredInputs.push(...inputProblems(inputs, `${file}: ${target}`, root));
    }
}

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
