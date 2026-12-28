// Applies `fork-manifest.json`: copies what a fork takes into a directory, and cuts the shared configs down to it. Also
// imported by `check-fork-manifest.mjs`, which inspects the result on every run, and by `audit-fork-manifest.mjs`.
//
//   node fork-manifest.mjs apply --to <dir> [--with go,rust,...] [--package <path>]...
//   node fork-manifest.mjs drift --fork <dir>
//   node fork-manifest.mjs resync --fork <dir>
//   node fork-manifest.mjs render
//
// `apply` records in the fork's `leyman-upstream.json` the commit it copied from and what it took. `drift`, run from an
// up-to-date checkout, reports what changed upstream in those files since then, and `resync` records that the fork has
// caught up. Neither compares the fork's files with this repository's: a fork keeps its own values (versions, images,
// names), so only upstream's changes are news.
//
// Has no dependencies, because CI's `test` job runs it straight from the checkout, with no `node_modules`.

import { execFileSync } from 'node:child_process';
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readlinkSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readSkillFrontmatter } from './skill-frontmatter.mjs';

export const workspaceRoot = path.resolve(import.meta.dirname, '../../..');

export const dependencyFields = [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
];

export const readManifest = () =>
    JSON.parse(readFileSync(path.join(import.meta.dirname, '../fork-manifest.json'), 'utf8'));

// `localeCompare` follows the machine's locale
const codeUnitOrder = (a, b) => Number(a > b) - Number(a < b);

export const covers = (classified, file) =>
    file === classified || file.startsWith(`${classified}/`);

// What Git would commit: tracked files that still exist, and new ones that aren't ignored
export const listFiles = () =>
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the checkout's own Git, in a script run by hand or CI
    execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
    })
        .split('\0')
        .filter(file => file !== '' && existsSync(path.join(workspaceRoot, file)));

// Some configs open with a comment on its own line
const readJson = file =>
    JSON.parse(
        readFileSync(file, 'utf8')
            .split('\n')
            .filter(line => !line.trimStart().startsWith('//'))
            .join('\n')
    );
const writeJson = (file, data) => {
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

const without = (object, names) =>
    Object.fromEntries(Object.entries(object).filter(([name]) => !names.has(name)));

const packageJsons = files => files.filter(file => path.basename(file) === 'package.json');

const dependencyRanges = packageJson =>
    dependencyFields.flatMap(field =>
        Object.entries(packageJson[field] ?? {}).map(([name, range]) => ({ field, name, range }))
    );

const copyFile = (file, to) => {
    const source = path.join(workspaceRoot, file);
    const target = path.join(to, file);
    mkdirSync(path.dirname(target), { recursive: true });
    if (lstatSync(source).isSymbolicLink()) {
        symlinkSync(readlinkSync(source), target);
    } else {
        copyFileSync(source, target);
    }
};

// A copied file may hold lines that only some forks take, between whole-line markers written as a comment of its own
// syntax (`#`, `//` or `<!-- -->`): `fork-manifest:when <condition>` opens a region kept only for a fork with that
// condition, `fork-manifest:repo-only` one that no fork keeps, and `fork-manifest:end` closes the innermost. Regions
// nest, and a line is kept only when every region around it is. The markers never reach a fork.
const markerComments = [
    ['#', ''],
    ['//', ''],
    ['<!--', '-->'],
];
const markerPrefix = 'fork-manifest:';

const parseMarker = line => {
    const trimmed = line.trim();
    const [open, close] = markerComments.find(
        ([start, end]) => trimmed.startsWith(start) && trimmed.endsWith(end)
    ) ?? ['', ''];
    const comment = trimmed.slice(open.length, trimmed.length - close.length).trim();
    if (open === '' || !comment.startsWith(markerPrefix)) {
        return null;
    }
    const body = comment.slice(markerPrefix.length);
    if (body === 'end' || body === 'repo-only') {
        return { kind: body };
    }
    const condition = /^when (?<condition>[\d\-a-z]+)$/v.exec(body)?.groups?.condition;
    return condition === undefined ? { kind: 'malformed', body } : { kind: 'when', condition };
};

/**
 * What is wrong with a file's region markers: a malformed marker, an unknown condition, an `end` with nothing open, or
 * a region never closed.
 *
 * @param text - the file's content
 * @param conditions - the manifest's conditions
 * @returns one message per problem, each starting with its line number
 */
export const regionProblems = (text, conditions) => {
    const problems = [];
    const open = [];
    for (const [index, line] of text.split('\n').entries()) {
        const marker = parseMarker(line);
        if (marker?.kind === 'malformed') {
            problems.push(`line ${index + 1}: unknown marker fork-manifest:${marker.body}`);
        } else if (marker?.kind === 'end') {
            if (open.pop() === undefined) {
                problems.push(`line ${index + 1}: fork-manifest:end with no region open`);
            }
        } else if (marker) {
            if (marker.kind === 'when' && !Object.hasOwn(conditions, marker.condition)) {
                problems.push(`line ${index + 1}: unknown condition \`${marker.condition}\``);
            }
            open.push(index + 1);
        }
    }
    return [
        ...problems,
        ...open.map(lineNumber => `line ${lineNumber}: region never closed by fork-manifest:end`),
    ];
};

// A blank line on both sides of a cut region would leave two in a row, so the second goes too
const cutRegions = (text, requested) => {
    const open = [];
    const kept = [];
    let hasCut = false;
    for (const line of text.split('\n')) {
        const marker = parseMarker(line);
        if (marker) {
            if (marker.kind === 'end') {
                open.pop();
            } else {
                open.push(marker.kind === 'when' && requested.has(marker.condition));
            }
            hasCut = true;
        } else if (!open.every(Boolean)) {
            hasCut = true;
        } else if (!(hasCut && line.trim() === '' && kept.at(-1)?.trim() === '')) {
            kept.push(line);
            hasCut = false;
        }
    }
    return kept.join('\n');
};

const cutConditionalRegions = ({ conditions }, requested, files, to) => {
    const marked = files
        .filter(file => !lstatSync(path.join(to, file)).isSymbolicLink())
        .map(file => ({ file, text: readFileSync(path.join(to, file), 'utf8') }))
        .filter(({ text }) => text.includes(markerPrefix));
    for (const { file, text } of marked) {
        const problems = regionProblems(text, conditions);
        if (problems.length > 0) {
            throw new Error(`${file}: ${problems.join('; ')}`);
        }
        writeFileSync(path.join(to, file), cutRegions(text, requested));
    }
};

// Dependencies only an unrequested condition uses, such as `@changesets/cli` without `publishing`. The catalog and
// patches are pruned to what is left afterwards.
const dropConditionalDependencies = (
    { dependencies, repoOnlyDependencies },
    requested,
    files,
    to
) => {
    const unrequested = new Set([
        ...Object.entries(dependencies)
            .filter(([condition]) => !requested.has(condition))
            .flatMap(([, names]) => names),
        ...repoOnlyDependencies,
    ]);
    for (const file of packageJsons(files)) {
        const target = path.join(to, file);
        const packageJson = readJson(target);
        const fields = dependencyFields.filter(field => Object.hasOwn(packageJson, field));
        for (const field of fields) {
            packageJson[field] = without(packageJson[field], unrequested);
        }
        writeJson(target, packageJson);
    }
};

// A kept target that names an unrequested condition's target must not keep waiting for it, nor hash its named input
const stripNxJson = ({ nx }, requested, to) => {
    const file = path.join(to, 'nx.json');
    const nxJson = readJson(file);
    const unrequested = group =>
        Object.entries(group)
            .filter(([condition]) => !requested.has(condition))
            .flatMap(([, names]) => names);
    const targets = new Set([...unrequested(nx.targets), ...nx.repoOnlyTargets]);
    const plugins = new Set(unrequested(nx.plugins));

    nxJson.plugins = nxJson.plugins.filter(plugin => !plugins.has(plugin.plugin ?? plugin));
    // The package generator's defaults name this repository and its owner, which a fork sets for itself
    const packageDefaults = nxJson.generators?.['@leyman/nx-plugin']?.package;
    if (packageDefaults) {
        delete packageDefaults.repository;
        delete packageDefaults.author;
    }
    const cutInputs = new Set(unrequested(nx.namedInputs).flatMap(name => [name, `^${name}`]));
    nxJson.namedInputs = without(nxJson.namedInputs, cutInputs);
    nxJson.targetDefaults = Object.fromEntries(
        Object.entries(without(nxJson.targetDefaults, targets)).map(([name, target]) => [
            name,
            {
                ...target,
                ...(target.dependsOn && {
                    dependsOn: target.dependsOn.filter(dependency => !targets.has(dependency)),
                }),
                ...(target.inputs && {
                    inputs: target.inputs.filter(input => !cutInputs.has(input)),
                }),
            },
        ])
    );
    writeJson(file, nxJson);

    const lifecycleFile = path.join(to, 'leyman/main/lifecycle.json');
    const lifecycle = readJson(lifecycleFile);
    // A fork keeps the target defaults its packages opt into later (`"barrelify": {}`), and `check-nx-targets` has
    // `lifecycle.json` bind each of them, so most bindings start with no project. Here every binding has one, and an
    // unused one stays an error
    writeJson(lifecycleFile, {
        ...lifecycle,
        bindings: without(lifecycle.bindings, targets),
        allowUnusedBindings: true,
    });

    // The plugin writes the targets it infers back into nx.json, so a cut one must be off there too
    const pluginFile = path.join(to, 'leyman/main/nx-plugin.json');
    const pluginOptions = readJson(pluginFile);
    // Read from the plugin's committed options schema, since this runs before anything is installed
    const targetNames = Object.keys(
        readJson(path.join(workspaceRoot, 'leyman/nx-plugin/out/schema.json')).properties.targets
            .properties
    );
    const cutPluginTargets = targetNames.filter(name => targets.has(name));
    writeJson(pluginFile, {
        ...pluginOptions,
        targets: {
            ...pluginOptions.targets,
            ...Object.fromEntries(cutPluginTargets.map(name => [name, false])),
        },
    });

    const projectFile = path.join(to, 'leyman/main/project.json');
    const project = readJson(projectFile);
    const projectTargets = new Set([...targets, ...nx.repoOnlyProjectTargets]);
    writeJson(projectFile, { ...project, targets: without(project.targets, projectTargets) });
};

const workspaceVersions = files =>
    new Map(
        packageJsons(files)
            .map(file => readJson(path.join(workspaceRoot, file)))
            .map(({ name, version }) => [name, version])
    );

// What the fork doesn't take comes from npm. Any release of this major, not this repo's exact version, since a release
// from this week isn't old enough for the fork's own `minimumReleaseAge`
const npmRange = version => {
    const [major, minor] = version.split('.', 2);
    return major === '0' ? `^0.${minor}.0` : `^${major}.0.0`;
};

const pointAtNpm = (files, to) => {
    const copied = packageJsons(files);
    const taken = new Set(copied.map(file => readJson(path.join(to, file)).name));
    const versions = workspaceVersions(listFiles());
    for (const file of copied) {
        const target = path.join(to, file);
        const packageJson = readJson(target);
        const external = dependencyRanges(packageJson).filter(
            ({ name, range }) => range.startsWith('workspace:') && !taken.has(name)
        );
        for (const { field, name } of external) {
            packageJson[field][name] = npmRange(versions.get(name));
        }
        writeJson(target, packageJson);
    }
};

// The plugin's defaults for what its options point at in this repo: the shared configs and its scripts, installed
const npmToolInputs = {
    configs: [{ externalDependencies: ['@leyman/configs'] }],
    tools: [{ externalDependencies: ['@leyman/nx-plugin'] }],
    checkPackage: [{ externalDependencies: ['@leyman/check-package', 'typescript'] }],
};

// Replaces each run of `run` in `array` (compared as JSON) with `replacement`
const replaceRuns = (array, run, replacement) => {
    const key = JSON.stringify;
    const result = [];
    for (let i = 0; i < array.length; ) {
        if (run.length > 0 && key(array.slice(i, i + run.length)) === key(run)) {
            result.push(...replacement);
            i += run.length;
        } else {
            result.push(array[i]);
            i++;
        }
    }
    return result;
};

// A fork installs the shared configs and the Nx plugin from npm instead of copying them: what points into their
// folders here points at the installed packages there, and nx.json holds what the plugin generates from that
const installTools = (files, to) => {
    const pluginFile = path.join(to, 'leyman/main/nx-plugin.json');
    const { scripts, inputs: toolInputs = {}, ...pluginOptions } = readJson(pluginFile);
    const { inputs: checkPackageInputs, ...checkPackage } = pluginOptions.checkPackage ?? {};
    const inputs = { ...toolInputs, checkPackage: checkPackageInputs };
    // Projects the fork doesn't have can't get or skip a target
    const inFork = root => existsSync(path.join(to, root));
    const targets = Object.fromEntries(
        Object.entries(pluginOptions.targets ?? {}).map(([name, target]) => {
            if (target === false) {
                return [name, target];
            }
            const kept = Object.fromEntries(
                Object.entries(target)
                    .map(([key, value]) => [
                        key,
                        Array.isArray(value) ? value.filter(root => inFork(root)) : value,
                    ])
                    .filter(([, value]) => !Array.isArray(value) || value.length > 0)
            );
            return [name, kept];
        })
    );
    writeJson(pluginFile, {
        ...pluginOptions,
        targets: Object.fromEntries(
            Object.entries(targets).filter(
                ([, target]) => target === false || Object.keys(target).length > 0
            )
        ),
        checkPackage,
    });

    const nxFile = path.join(to, 'nx.json');
    let nxJson = readJson(nxFile);
    const replaceInputs = list => {
        let current = list;
        for (const [name, replacement] of Object.entries(npmToolInputs)) {
            current = replaceRuns(current, inputs[name] ?? [], replacement);
        }
        return current;
    };
    nxJson.namedInputs = Object.fromEntries(
        Object.entries(nxJson.namedInputs).map(([name, list]) => [name, replaceInputs(list)])
    );
    nxJson.targetDefaults = Object.fromEntries(
        Object.entries(nxJson.targetDefaults).map(([name, target]) => [
            name,
            target.inputs ? { ...target, inputs: replaceInputs(target.inputs) } : target,
        ])
    );
    if (scripts) {
        // Each script runs as the bin the package names it by
        const { bin } = readJson(path.join(workspaceRoot, 'leyman/nx-plugin/package.json'));
        let text = JSON.stringify(nxJson);
        for (const [name, file] of Object.entries(bin)) {
            text = text.replaceAll(`${scripts}/${path.posix.basename(file)}`, () => name);
        }
        nxJson = JSON.parse(text);
    }
    writeJson(nxFile, nxJson);

    // A target can't wait on a project the fork installs instead, such as building check-package before running it
    const copied = packageJsons(files).map(file => readJson(path.join(to, file)));
    const names = new Set(copied.map(({ name }) => name));
    const forkedNxJson = readJson(nxFile);
    forkedNxJson.targetDefaults = Object.fromEntries(
        Object.entries(forkedNxJson.targetDefaults).map(([name, target]) => [
            name,
            target.dependsOn
                ? {
                      ...target,
                      dependsOn: target.dependsOn.filter(
                          dependency => !dependency.projects?.every(project => !names.has(project))
                      ),
                  }
                : target,
        ])
    );
    writeJson(nxFile, forkedNxJson);

    // Only a package another one depends on gets `sync-injected`, and the packages that depended on some here are on npm
    const dependedOn = new Set(
        copied.flatMap(packageJson => dependencyRanges(packageJson).map(({ name }) => name))
    );
    const undepended = packageJsons(files)
        .filter(file => !dependedOn.has(readJson(path.join(to, file)).name))
        .map(file => path.join(to, path.dirname(file), 'project.json'))
        .filter(projectFile => existsSync(projectFile))
        .filter(projectFile => readJson(projectFile).targets?.['sync-injected']);
    for (const projectFile of undepended) {
        const project = readJson(projectFile);
        delete project.targets['sync-injected'];
        writeJson(projectFile, project);
    }

    for (const file of ['biome.json', 'tsconfig.json']) {
        const target = path.join(to, file);
        writeFileSync(
            target,
            readFileSync(target, 'utf8').replaceAll(
                './leyman/configs/',
                './leyman/main/node_modules/@leyman/configs/'
            )
        );
    }
};

// Nx's sync generator fills in `references` from each package's dependencies, once there are dependencies to read
const dropMissingReferences = (files, to) => {
    const tsconfigs = files.filter(file => path.basename(file) === 'tsconfig.json');
    for (const file of tsconfigs) {
        const target = path.join(to, file);
        const tsconfig = readJson(target);
        if (!tsconfig.references) {
            continue;
        }

        tsconfig.references = tsconfig.references.filter(reference =>
            existsSync(path.join(path.dirname(target), reference.path))
        );
        writeJson(target, tsconfig);
    }
};

// Cargo reads no crate of a workspace when one of its members is missing
const dropMissingCrates = (files, to) => {
    const cargoToml = 'Cargo.toml';
    if (!files.includes(cargoToml)) {
        return;
    }
    const target = path.join(to, cargoToml);
    const text = readFileSync(target, 'utf8');
    const membersPattern = /^members = \[\n(?<lines>(?: {4}"[^\n"]+",\n)*)\]$/mv;
    const { lines } = membersPattern.exec(text)?.groups ?? {};
    if (lines === undefined) {
        throw new Error(
            `${cargoToml} no longer lists \`members\` one to a line: update dropMissingCrates`
        );
    }
    const members = lines
        .split('\n')
        .filter(line => line !== '' && existsSync(path.join(to, line.split('"', 2)[1])));
    const kept = members.length === 0 ? 'members = []' : `members = [\n${members.join('\n')}\n]`;
    writeFileSync(
        target,
        text.replace(membersPattern, () => kept)
    );
};

const catalogReferences = (files, to) => {
    const references = new Map();
    const ranges = packageJsons(files).flatMap(file =>
        dependencyRanges(readJson(path.join(to, file)))
    );
    const fromCatalogs = ranges.filter(({ range }) => range.startsWith('catalog:'));
    for (const { name, range } of fromCatalogs) {
        const catalog = range.slice('catalog:'.length);
        references.set(catalog, new Set([...(references.get(catalog) ?? []), name]));
    }
    return references;
};

const entryName = line => /^\s*'?(?<name>[^\s':][^':]*)'?:/v.exec(line)?.groups?.name;

// Line by line, to keep the file's comments. Everything cut here is one line, under the comments that explain it
const pruneWorkspaceYaml = ({ workspaceGlobs }, files, to) => {
    const file = path.join(to, 'pnpm-workspace.yaml');
    const references = catalogReferences(files, to);
    const globs = new Set(workspaceGlobs);
    const output = [];
    let section = '';
    let catalog = '';
    let comments = [];
    let catalogHeader = [];
    let hasCatalogs = false;
    let patchesHeader = [];

    for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (/^\S/v.test(line) && !line.startsWith('#')) {
            section = line.slice(0, line.indexOf(':'));
        }
        if (line.trimStart().startsWith('#')) {
            comments.push(line);
        } else if (section === 'packages' && line.startsWith('  - ')) {
            const glob = line.slice('  - '.length).replaceAll("'", '');
            if (globs.has(glob) || glob.startsWith('!')) {
                output.push(...comments, line);
            }
            comments = [];
        } else if (section === 'catalog' && line.startsWith('  ')) {
            if (references.get('')?.has(entryName(line))) {
                output.push(...comments, line);
            }
            comments = [];
        } else if (line === 'patchedDependencies:') {
            // Written with the first patch kept
            patchesHeader = [...comments, line];
            comments = [];
        } else if (section === 'patchedDependencies' && line.startsWith('  ')) {
            // A patch only applies to what the fork installs directly: a dependency of a package it takes from npm
            // resolves by that package's own range
            const entry = entryName(line);
            const name = entry.slice(0, entry.lastIndexOf('@'));
            const patch = line.slice(line.lastIndexOf(': ') + ': '.length).trim();
            if (references.values().some(names => names.has(name))) {
                output.push(...patchesHeader, ...comments, line);
                patchesHeader = [];
            } else {
                rmSync(path.join(to, patch));
                files.splice(files.indexOf(patch), 1);
            }
            comments = [];
        } else if (section === 'catalogs') {
            if (/^ {2}\S/v.test(line)) {
                catalog = entryName(line);
                catalogHeader = [...comments, line];
            } else if (references.get(catalog)?.has(entryName(line))) {
                output.push(...(hasCatalogs ? [] : ['catalogs:']), ...catalogHeader, line);
                hasCatalogs = true;
                catalogHeader = [];
            }
            comments = [];
        } else {
            output.push(...comments, line);
            comments = [];
        }
    }
    writeFileSync(file, output.join('\n'));
};

// The devcontainer's user, compose service and display name say `leyman`. A fork takes its own repository's name, so
// its container isn't named after this one. Each replacement must match, so a rewording here fails `apply` loudly.

// Linux user names are at most 32 characters
const maxUsername = 32;

/**
 * The name a fork's devcontainer takes: its folder's name, as a Linux user name and compose service name.
 *
 * @param to - the fork's folder
 * @returns lower-case letters, digits and single dashes, starting with a letter, `dev` if nothing is left
 */
export const devcontainerName = to => {
    const words =
        path
            .basename(path.resolve(to))
            .toLowerCase()
            .match(/[\da-z]+/gv) ?? [];
    const name = words
        .join('-')
        .replace(/^[\d\-]+/v, '')
        .slice(0, maxUsername);
    const trimmed = name.endsWith('-') ? name.slice(0, -1) : name;
    return trimmed || 'dev';
};

const devcontainerRenames = name => ({
    '.devcontainer/Dockerfile': [['ARG USER=leyman\n', `ARG USER=${name}\n`]],
    '.devcontainer/devcontainer.json': [
        ['"name": "Leyman",', `"name": ${JSON.stringify(name)},`],
        ['"service": "leyman",', `"service": ${JSON.stringify(name)},`],
        ['"remoteUser": "leyman",', `"remoteUser": ${JSON.stringify(name)},`],
    ],
    '.devcontainer/docker-compose.yml': [
        ['\nservices:\n  leyman:\n', `\nservices:\n  ${name}:\n`],
        ["every worktree's service is `leyman`.", `every worktree's service is \`${name}\`.`],
    ],
});

/**
 * Replaces text in the copied files, each replacement exactly once.
 *
 * @param files - files `apply` copied; a file not among them is skipped
 * @param to - directory `apply` wrote to
 * @param replacementsByFile - for each file, `[from, to]` pairs
 * @param table - the name of the table they came from, for the error
 * @throws {Error} when a file no longer has the text to replace
 */
const replaceExactly = (files, to, replacementsByFile, table) => {
    for (const [file, replacements] of Object.entries(replacementsByFile)) {
        if (!files.includes(file)) {
            continue;
        }
        const target = path.join(to, file);
        let text = readFileSync(target, 'utf8');
        for (const [from, replacement] of replacements) {
            if (!text.includes(from)) {
                throw new Error(`${file} no longer has ${JSON.stringify(from)}: update ${table}`);
            }
            text = text.replace(from, () => replacement);
        }
        writeFileSync(target, text);
    }
};

const renameDevcontainer = (files, to) => {
    replaceExactly(files, to, devcontainerRenames(devcontainerName(to)), 'devcontainerRenames');
};

// The devcontainer's Nx cache reads this repository's hosted cache by default, and CI here writes to it with an OIDC
// audience the server defaults to. A fork has neither: its cache has no upstream until it sets one, and writing to one
// needs the audience that upstream verifies.
const cacheDefaults = {
    '.devcontainer/docker-compose.yml': [
        [
            `      # Reads results it doesn't have from the hosted cache that CI on main writes to (\`infra/nx-cache\`), never
      # writes there. Set NX_CACHE_SERVER_UPSTREAM empty (e.g. in \`.devcontainer/.env\`) to work offline
      NX_CACHE_SERVER_UPSTREAM: \${NX_CACHE_SERVER_UPSTREAM-https://leyman-nx-cache.leyman.workers.dev}
`,
            `      # With NX_CACHE_SERVER_UPSTREAM set (e.g. in \`.devcontainer/.env\`), reads results it doesn't have from a
      # hosted cache that CI on main writes to, and never writes there. None by default
      NX_CACHE_SERVER_UPSTREAM: \${NX_CACHE_SERVER_UPSTREAM-}
`,
        ],
    ],
    '.devcontainer/nx-cache-server.mjs': [
        [
            "const oidcAudience = process.env.NX_CACHE_SERVER_OIDC_AUDIENCE ?? 'leyman-nx-cache';\n",
            'const oidcAudience = process.env.NX_CACHE_SERVER_OIDC_AUDIENCE;\n',
        ],
        [
            "        'NX_CACHE_SERVER_UPSTREAM_WRITE=github-oidc needs a GitHub Actions job with `id-token: write`'\n    );\n}\n",
            "        'NX_CACHE_SERVER_UPSTREAM_WRITE=github-oidc needs a GitHub Actions job with `id-token: write`'\n    );\n}\nif (writesUpstream && !oidcAudience) {\n    throw new Error(\n        'NX_CACHE_SERVER_UPSTREAM_WRITE=github-oidc needs NX_CACHE_SERVER_OIDC_AUDIENCE, the audience the upstream verifies'\n    );\n}\n",
        ],
    ],
};

const neutralizeCacheDefaults = (files, to) => {
    replaceExactly(files, to, cacheDefaults, 'cacheDefaults');
};

/**
 * Where a fork records what it took from this repository, and from which commit.
 */
export const upstreamFile = 'leyman-upstream.json';

const upstreamRepository = 'https://github.com/JacobLey/leyman';

const mainReadme = 'leyman/main/README.md';
const textWidth = text => [...text].length;
// The separator row's `---`
const minimumColumnWidth = 3;

// Pads each column to its widest cell, as Biome formats a Markdown table
const markdownTable = rows => {
    const widths = rows[0].map((_cell, column) =>
        Math.max(minimumColumnWidth, ...rows.map(row => textWidth(row[column])))
    );
    const line = row =>
        `| ${row.map((text, column) => text + ' '.repeat(widths[column] - textWidth(text))).join(' | ')} |`;
    return [
        line(rows[0]),
        line(widths.map(columnWidth => '-'.repeat(columnWidth))),
        ...rows.slice(1).map(row => line(row)),
    ];
};

const scriptsHeading = '## Scripts\n\n';
const scriptRowPattern = /^\| \[`[^`]+`\]\(\.\/scripts\/(?<script>[^\)]+)\)/v;

// The tools package's README lists its scripts, most of which check this repository's own setup (the fork manifest
// among them) and stay here. A fork's copy lists only the scripts it took, and says where the rest went. Each part must
// still match, so a rewording here fails `apply` instead of leaving the list half cut.
const rewriteMainReadme = (files, to) => {
    if (!files.includes(mainReadme)) {
        return;
    }
    const target = path.join(to, mainReadme);
    const text = readFileSync(target, 'utf8');
    const lines = text.split('\n');
    const rows = lines.filter(line => scriptRowPattern.test(line));
    if (!text.includes(scriptsHeading) || rows.length === 0) {
        throw new Error(
            `${mainReadme} no longer has a "## Scripts" table of ./scripts links: update rewriteMainReadme`
        );
    }
    const isTaken = row =>
        existsSync(path.join(to, 'leyman/main/scripts', scriptRowPattern.exec(row).groups.script));
    const header = lines.findIndex(line => line === '| Script' || line.startsWith('| Script '));
    const kept = lines.filter(line => !scriptRowPattern.test(line) || isTaken(line));
    const hasRows = rows.some(row => isTaken(row));
    const withoutTable = hasRows
        ? kept
        : kept.filter((_line, index) => index !== header && index !== header + 1);
    const table = withoutTable.filter(line => line.startsWith('| '));
    const repadded = hasRows
        ? markdownTable(
              table
                  .filter((_line, index) => index !== 1)
                  .map(line =>
                      line
                          .replaceAll(/^\| | \|$/gv, '')
                          .split(' | ')
                          .map(cell => cell.trim())
                  )
          )
        : [];
    const tableStart = withoutTable.indexOf(table[0]);
    const relaid = hasRows
        ? [
              ...withoutTable.slice(0, tableStart),
              ...repadded,
              ...withoutTable.slice(tableStart + table.length),
          ]
        : withoutTable;
    const note = [
        `This repository was started from [leyman](${upstreamRepository})'s fork manifest. The manifest, and the scripts that apply and check it, stay in leyman: \`${upstreamFile}\` records what was taken and from which commit, and from a checkout of leyman \`node leyman/main/scripts/fork-manifest.mjs drift --fork <this repository>\` lists what changed upstream since.`,
        ...(hasRows ? ['', 'The scripts this repository took:', '', ''] : ['']),
    ].join('\n');
    writeFileSync(
        target,
        relaid.join('\n').replace(scriptsHeading, () => scriptsHeading + note)
    );
};

/**
 * The skills a fork gets from the packages it installs from npm instead of copying: each ships `skills/<name>/SKILL.md`,
 * which pnpm links into `.agents/skills` once `pnpm-workspace.yaml` approves the package.
 *
 * @param files - files `apply` copied
 * @param to - directory `apply` wrote to
 * @returns each skill, with the package that ships it, in package order
 */
const installedSkills = (files, to) => {
    const copied = packageJsons(files).map(file => readJson(path.join(to, file)));
    const taken = new Set(copied.map(({ name }) => name));
    const installed = new Set(
        copied.flatMap(packageJson => dependencyRanges(packageJson).map(({ name }) => name))
    );
    const committed = listFiles();
    return packageJsons(committed)
        .map(file => ({
            directory: path.posix.dirname(file),
            ...readJson(path.join(workspaceRoot, file)),
        }))
        .filter(({ name }) => installed.has(name) && !taken.has(name))
        .toSorted((a, b) => codeUnitOrder(a.name, b.name))
        .flatMap(({ directory, name: packageName }) =>
            committed
                .filter(file => {
                    const [skillsDirectory, skill, skillFile, ...rest] = path.posix
                        .relative(directory, file)
                        .split('/');
                    return (
                        skillsDirectory === 'skills' &&
                        skill &&
                        skillFile === 'SKILL.md' &&
                        rest.length === 0
                    );
                })
                .map(file => ({
                    ...readSkillFrontmatter(
                        file,
                        readFileSync(path.join(workspaceRoot, file), 'utf8')
                    ),
                    packageName,
                }))
        );
};

const quoteYamlKey = key => (/^[\w\-]+$/v.test(key) ? key : `'${key}'`);

// This repository's `permissions` stay here (a `repo-only` region): its packages' skills link to their source. A fork
// installs them from npm, so pnpm links the copies it installed, approved as `nx-plugin init` approves them.
const approveInstalledSkills = (skills, to) => {
    const packages = [...new Set(skills.map(({ packageName }) => packageName))];
    if (packages.length === 0) {
        return;
    }
    const file = path.join(to, 'pnpm-workspace.yaml');
    const text = readFileSync(file, 'utf8');
    if (/^permissions:/mv.test(text)) {
        throw new Error(
            'pnpm-workspace.yaml still has `permissions` after its regions were cut: keep them in a repo-only region'
        );
    }
    const block = [
        "# The skills the framework's packages ship for coding agents",
        'permissions:',
        ...packages.flatMap(name => [`  ${quoteYamlKey(name)}:`, '    skills: true']),
    ];
    writeFileSync(file, `${text.trimEnd()}\n\n${block.join('\n')}\n`);
};

const agentsGuide = 'AGENTS.md';
const generatedLinePattern = /^<!-- @(?:generated-signature|manual-end|manual-start)\b.*-->$/v;

// This repository's `AGENTS.md` lists every skill here, generated by `docs/scripts/populate-docs.mjs`, which a fork
// doesn't take. A fork's lists the skills it took and those its installed packages ship, and is its own to edit from
// then on: the signature and manual-section markers go, the prose of the manual sections stays.
const writeAgentsGuide = (files, to, skills) => {
    if (!files.includes(agentsGuide)) {
        return;
    }
    const target = path.join(to, agentsGuide);
    const lines = readFileSync(target, 'utf8').split('\n');
    const start = lines.findIndex(line => line.startsWith('| Skill '));
    if (start === -1) {
        throw new Error(`${agentsGuide} no longer has a "| Skill" table: update writeAgentsGuide`);
    }
    const end = lines.findIndex((line, index) => index > start && !line.startsWith('|'));
    const taken = files
        .filter(file => /(?:^|\/)\.agents\/skills\/[^\/]+\/SKILL\.md$/v.test(file))
        .map(file => {
            const owner = file.slice(0, file.indexOf('.agents/'));
            return {
                ...readSkillFrontmatter(file, readFileSync(path.join(to, file), 'utf8')),
                link: `./${file}`,
                source: owner === '' ? 'this repository' : `\`${owner.slice(0, -1)}\`'s own`,
            };
        });
    const shipped = skills.map(skill => ({
        ...skill,
        source: `shipped by \`${skill.packageName}\``,
    }));
    const rows = [...taken, ...shipped]
        .toSorted((a, b) => codeUnitOrder(a.name, b.name))
        .map(({ description, link, name, source }) => [
            link ? `[\`${name}\`](${link})` : `\`${name}\``,
            description.replaceAll('|', String.raw`\|`),
            source,
        ]);
    const text = [
        ...lines.slice(0, start),
        ...markdownTable([['Skill', 'What it covers', 'Source'], ...rows]),
        ...lines.slice(end === -1 ? lines.length : end),
    ]
        .filter(line => !generatedLinePattern.test(line))
        .join('\n')
        .replace(/^\n+/v, '')
        .replaceAll(/\n{3,}/gv, '\n\n');
    writeFileSync(target, text);
};

const fencePattern = /^ {0,3}(?:`{3}|~{3})/v;
const inlineCodePattern = /`[^\n`]+`/gv;
const linkPattern = /\]\((?<target>[^\s\)]+)(?<title> "[^\n"]*")?\)/gv;

/**
 * Rewrites each of Markdown's inline links outside code: fenced blocks and inline spans are left alone.
 *
 * @param text - Markdown
 * @param replace - given each link's target, returns the target to write
 * @returns the text with each link replaced
 */
const mapLinks = (text, replace) => {
    let isFenced = false;
    return text
        .split('\n')
        .map(line => {
            if (fencePattern.test(line)) {
                isFenced = !isFenced;
            }
            if (isFenced) {
                return line;
            }
            // Blanked to the same length, so a link's index still points into the line
            const blanked = line.replaceAll(inlineCodePattern, code => ' '.repeat(code.length));
            let mapped = '';
            let from = 0;
            for (const { groups, index } of blanked.matchAll(linkPattern)) {
                mapped += `${line.slice(from, index)}](${replace(groups.target)}${groups.title ?? ''})`;
                from = index + `](${groups.target}${groups.title ?? ''})`.length;
            }
            return mapped + line.slice(from);
        })
        .join('\n');
};

const isRelativeLink = target => !/^(?:[a-z][\d+\-.a-z]*:|#|\/)/iv.test(target);

/**
 * Where a relative link in a file points, from the workspace's root.
 *
 * @param file - the file the link is in
 * @param target - the link, which may end in an anchor
 * @returns the path, and the anchor with its `#` (or empty)
 */
const resolveLink = (file, target) => {
    const hash = target.indexOf('#');
    const linked = hash === -1 ? target : target.slice(0, hash);
    return {
        anchor: hash === -1 ? '' : target.slice(hash),
        resolved:
            linked === '' ? file : path.posix.join(path.posix.dirname(file), decodeURI(linked)),
    };
};

const markdownFiles = files => files.filter(file => file.endsWith('.md'));

// A copied file may link to what a fork doesn't take: an example in a package this repository publishes, or a skill
// for a condition the fork didn't ask for. In the fork, such a link points at this repository on GitHub, so it still
// leads somewhere, while the link here stays relative and current. Followed through symlinks, which GitHub doesn't
// resolve in a URL, and only to what Git would commit, which is all that GitHub has.
const pointLinksUpstream = (files, to) => {
    const committed = listFiles();
    const isCommitted = file => committed.some(committedFile => covers(file, committedFile));
    const upstreamUrl = (file, link) => {
        if (!isRelativeLink(link)) {
            return link;
        }
        const { anchor, resolved } = resolveLink(file, link);
        const source = path.join(workspaceRoot, resolved);
        if (existsSync(path.join(to, resolved)) || !existsSync(source)) {
            return link;
        }
        const real = path.relative(workspaceRoot, realpathSync(source)).split(path.sep).join('/');
        if (real.startsWith('..') || !isCommitted(real)) {
            return link;
        }
        const kind = statSync(source).isDirectory() ? 'tree' : 'blob';
        return `${upstreamRepository}/${kind}/main/${real}${anchor}`;
    };
    for (const file of markdownFiles(files)) {
        const target = path.join(to, file);
        writeFileSync(
            target,
            mapLinks(readFileSync(target, 'utf8'), link => upstreamUrl(file, link))
        );
    }
};

// A file this repository generates with `docs/scripts/populate-docs.mjs` other than `AGENTS.md`, such as the
// devcontainer skill, is a fork's own to edit, as nothing there regenerates it: the signature and manual-section markers
// go, and the rest stays as it is.
const unsignGeneratedFiles = (files, to) => {
    for (const file of markdownFiles(files)) {
        const target = path.join(to, file);
        const text = readFileSync(target, 'utf8');
        if (file !== agentsGuide && text.includes('Generated by docs/scripts/populate-docs.mjs')) {
            writeFileSync(
                target,
                text
                    .split('\n')
                    .filter(line => !generatedLinePattern.test(line))
                    .join('\n')
                    .replaceAll(/\n{3,}/gv, '\n\n')
            );
        }
    }
};

const git = (...args) =>
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the checkout's own Git, in a script run by hand or CI
    execFileSync('git', args, { cwd: workspaceRoot, encoding: 'utf8' });

const headCommit = () => git('rev-parse', 'HEAD').trim();

const shortCommit = commit => git('rev-parse', '--short', commit).trim();

const writeUpstream = (to, { commit, conditions, extraPackages, files }) => {
    writeJson(path.join(to, upstreamFile), {
        $comment:
            'What this repository took from leyman, and the commit it was taken at. From a checkout of leyman, `node leyman/main/scripts/fork-manifest.mjs drift --fork <this repository>` lists what changed upstream since, and `resync` records that it has caught up.',
        repository: upstreamRepository,
        with: conditions,
        packages: extraPackages,
        // Code-unit order, as Git lists paths: `localeCompare` follows the machine's locale
        files: files.toSorted((a, b) => Number(a > b) - Number(a < b)),
        commit,
    });
};

const readUpstream = fork => {
    const file = path.join(fork, upstreamFile);
    if (!existsSync(file)) {
        throw new Error(`No ${upstreamFile} in ${fork}: apply the manifest to it first`);
    }
    return readJson(file);
};

// The package a fork is applied with by the audit, which installs and verifies it, and by check-fork-manifest, which
// checks its skills: one real, small package, so the fork has a `tools/` directory as a real one does.
export const samplePackage = 'tools/parse-cwd';

/**
 * Copies what a fork with these conditions takes, and cuts the shared configs down to it.
 *
 * @param options - required
 * @param options.conditions - condition tags the fork asks for
 * @param options.extraPackages - workspace packages to bring along, as paths
 * @param options.to - directory to write to
 * @returns what was copied and what was skipped, with the reason
 * @throws {Error} for a condition the manifest doesn't list
 */
export const apply = ({ conditions = [], extraPackages = [], to }) => {
    const commit = headCommit();
    const manifest = readManifest();
    const unknown = conditions.filter(condition => !Object.hasOwn(manifest.conditions, condition));
    if (unknown.length > 0) {
        throw new Error(`Unknown conditions: ${unknown.join(', ')}`);
    }
    const requested = new Set(conditions);
    const candidates = [...manifest.entries, ...manifest.packages];
    const taken = candidates.filter(({ when }) => when === undefined || requested.has(when));
    const skipped = candidates.filter(({ when }) => when !== undefined && !requested.has(when));
    const paths = [...taken.map(entry => entry.path), ...extraPackages];

    const files = listFiles().filter(file => paths.some(entryPath => covers(entryPath, file)));
    for (const file of files) {
        copyFile(file, to);
    }
    cutConditionalRegions(manifest, requested, files, to);
    stripNxJson(manifest, requested, to);
    dropConditionalDependencies(manifest, requested, files, to);
    pointAtNpm(files, to);
    installTools(files, to);
    dropMissingReferences(files, to);
    dropMissingCrates(files, to);
    pruneWorkspaceYaml(manifest, files, to);
    const skills = installedSkills(files, to);
    approveInstalledSkills(skills, to);
    renameDevcontainer(files, to);
    neutralizeCacheDefaults(files, to);
    rewriteMainReadme(files, to);
    writeAgentsGuide(files, to, skills);
    unsignGeneratedFiles(files, to);
    pointLinksUpstream(files, to);
    writeUpstream(to, { commit, conditions, extraPackages, files });
    return { files, skipped, taken };
};

/**
 * The files the manifest gives a fork with these options at the checkout's commit, committed ones only.
 *
 * @param upstream - the fork's record
 * @returns each path
 */
const currentFiles = ({ with: conditions, packages }) => {
    const manifest = readManifest();
    const requested = new Set(conditions);
    const paths = [
        ...[...manifest.entries, ...manifest.packages]
            .filter(({ when }) => when === undefined || requested.has(when))
            .map(entry => entry.path),
        ...packages,
    ];
    return git('ls-files', '-z')
        .split('\0')
        .filter(file => file !== '' && paths.some(entryPath => covers(entryPath, file)));
};

/**
 * Files added to this checkout between two commits. Of what a fork takes, these are the files new to it, as opposed to
 * one it was given and dropped (a patch for a plugin it doesn't use) or never took (one it wrote itself).
 *
 * @param from - the fork's recorded commit
 * @param to - this checkout's commit
 * @returns the added paths
 */
const createdSince = (from, to) =>
    new Set(
        git('diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', from, to)
            .split('\0')
            .filter(file => file !== '')
    );

/**
 * What changed upstream, in the files a fork took, since the commit it took them at.
 *
 * @param fork - the fork's root
 * @returns the commit, each changed or removed file with the commits that touched it, and each new file
 * @throws {Error} when the fork has no record, or this checkout lacks its commit
 */
export const drift = fork => {
    const upstream = readUpstream(fork);
    try {
        git('cat-file', '-t', upstream.commit);
    } catch (error) {
        throw new Error(
            `This checkout doesn't have ${upstream.commit}: fetch leyman's full history (git fetch --unshallow)`,
            { cause: error }
        );
    }
    const head = headCommit();
    const current = currentFiles(upstream);
    const taken = new Set(upstream.files);
    const created = createdSince(upstream.commit, head);
    const changed = upstream.files
        .map(file => ({
            file,
            removed: !current.includes(file),
            commits: git('log', '--format=%h %s', `${upstream.commit}..${head}`, '--', file)
                .split('\n')
                .filter(line => line !== ''),
        }))
        .filter(({ commits }) => commits.length > 0);
    return {
        from: shortCommit(upstream.commit),
        to: shortCommit(head),
        added: current.filter(file => created.has(file) && !taken.has(file)),
        changed,
    };
};

/**
 * Records that a fork has caught up with the checkout: its commit, and the files it took. Those are the recorded files
 * the manifest still gives it, plus the files `drift` listed as new that it now has, all only while the fork still has
 * them. Any other file at a manifest path is the fork's own (its `AGENTS.md`, say), so it stays out of the record, or
 * every later `drift` would report this repository's edits to it.
 *
 * @param fork - the fork's root
 * @returns the commits it moved between
 */
export const resync = fork => {
    const upstream = readUpstream(fork);
    const current = currentFiles(upstream);
    const commit = headCommit();
    const taken = new Set(upstream.files);
    const created = createdSince(upstream.commit, commit);
    writeUpstream(fork, {
        commit,
        conditions: upstream.with,
        extraPackages: upstream.packages,
        files: current.filter(
            file => (taken.has(file) || created.has(file)) && existsSync(path.join(fork, file))
        ),
    });
    return { from: shortCommit(upstream.commit), to: shortCommit(commit) };
};

const printDrift = ({ from, to, changed, added }) => {
    if (changed.length === 0 && added.length === 0) {
        console.log(`Nothing upstream changed in what the fork took, from ${from} to ${to}`);
        return;
    }
    console.log(`Upstream changes from ${from} to ${to}, in what the fork took:`);
    for (const { file, removed, commits } of changed) {
        console.log(`\n${file}${removed ? ' (removed or moved upstream)' : ''}`);
        for (const commit of commits) {
            console.log(`  ${commit}`);
        }
    }
    if (added.length > 0) {
        console.log('\nNew upstream, in what the fork takes:');
        for (const file of added) {
            console.log(`  ${file}`);
        }
    }
    console.log(
        `\nRead a change with \`git diff ${from} ${to} -- <file>\`, apply what fits the fork, then \`resync\`.`
    );
};

const skillFile = path.join(workspaceRoot, '.agents/skills/fork-manifest/SKILL.md');
const skillStart = '<!-- fork-manifest:start -->';
const skillEnd = '<!-- fork-manifest:end -->';

const table = (heading, rows) => [
    `### ${heading}`,
    '',
    '| Path | Why |',
    '|------|-----|',
    ...rows.map(({ path: entryPath, why }) => `| \`${entryPath}\` | ${why} |`),
    '',
];

/**
 * The skill's text, with its table generated from the manifest.
 *
 * @returns the whole file
 */
export const renderSkill = () => {
    const { conditions, entries, packages, repoOnly } = readManifest();
    const candidates = [...entries, ...packages];
    const text = readFileSync(skillFile, 'utf8');
    const lines = [
        ...table(
            'Every fork',
            candidates.filter(({ when }) => when === undefined)
        ),
        ...Object.entries(conditions)
            .filter(([condition]) => candidates.some(({ when }) => when === condition))
            .flatMap(([condition, description]) =>
                table(
                    `\`${condition}\`: ${description}`,
                    candidates.filter(({ when }) => when === condition)
                )
            ),
        ...table('Stays in this repo', repoOnly),
    ];
    return [
        text.slice(0, text.indexOf(skillStart) + skillStart.length),
        ...lines,
        text.slice(text.indexOf(skillEnd)),
    ].join('\n');
};

export const readSkill = () => readFileSync(skillFile, 'utf8');

const dependsOnProblems = ({ targetDefaults }) =>
    Object.entries(targetDefaults).flatMap(([name, { dependsOn = [] }]) =>
        dependsOn
            .filter(dependency => typeof dependency === 'string')
            .map(dependency => dependency.replace(/^\^/v, ''))
            .filter(dependency => !Object.hasOwn(targetDefaults, dependency))
            .map(dependency => `nx.json ${name}: depends on missing target ${dependency}`)
    );

const workspacePaths = text =>
    text
        .matchAll(/(?:\$\{NX_WORKSPACE_ROOT\}|\{workspaceRoot\})\/(?<file>[\w\-.\/]+)/gv)
        .map(({ groups }) => groups.file)
        .toArray();

// A command run from the workspace's root may name a script by its plain path
const rootRelativePaths = ({ options = {} }) =>
    options.cwd === '{workspaceRoot}'
        ? (options.commands ?? [])
              .flatMap(command => command.split(/\s+/v))
              .filter(word => /^[\w\-]+(?:\/[\w\-.]+)+\.\w+$/v.test(word))
        : [];

// Files a fork has once it first installs, which the copied files can't show: it resolves its own lockfile
const installedFiles = new Set(['pnpm-lock.yaml']);

const targetFileProblems = ({ targetDefaults }, to) =>
    Object.entries(targetDefaults).flatMap(([name, target]) =>
        [
            ...workspacePaths(
                JSON.stringify([
                    target.options?.commands ?? [],
                    (target.inputs ?? []).filter(
                        input => typeof input === 'string' && !input.includes('*')
                    ),
                ])
            ),
            ...rootRelativePaths(target),
        ]
            .filter(file => !installedFiles.has(file) && !existsSync(path.join(to, file)))
            .map(file => `nx.json ${name}: names ${file}, which the fork doesn't have`)
    );

// An input glob a fork's files can't match, by the directory it starts in. One with no file in it yet, such as `docs/`
// for a fork that will add its own, is for a condition or a region to leave out
const targetGlobProblems = ({ namedInputs, targetDefaults }, to) =>
    [
        ...Object.entries(namedInputs).map(([name, inputs]) => [`namedInputs.${name}`, inputs]),
        ...Object.entries(targetDefaults).map(([name, { inputs = [] }]) => [name, inputs]),
    ].flatMap(([name, inputs]) =>
        inputs
            .filter(input => typeof input === 'string' && input.includes('*'))
            .map(input => ({
                input,
                directory: /^\{workspaceRoot\}\/(?<directory>[\w\-.\/]+)\//v.exec(input)?.groups
                    .directory,
            }))
            .filter(
                ({ directory }) => directory !== undefined && !existsSync(path.join(to, directory))
            )
            .map(
                ({ input }) => `nx.json ${name}: hashes ${input}, a directory the fork doesn't have`
            )
    );

const namedInputProblems = ({ targetDefaults }, stripped) =>
    Object.entries(targetDefaults).flatMap(([name, { inputs = [] }]) =>
        inputs
            .filter(input => typeof input === 'string')
            .map(input => input.replace(/^\^/v, ''))
            .filter(input => stripped.has(input))
            .map(input => `nx.json ${name}: uses stripped input ${input}`)
    );

const pluginProblems = ({ plugins = [] }, to) =>
    plugins
        .map(plugin => plugin.plugin ?? plugin)
        .filter(plugin => plugin.startsWith('.') && !existsSync(path.join(to, plugin)))
        .map(plugin => `nx.json plugin ${plugin}: missing`);

const bindingProblems = ({ targetDefaults }, to) => {
    const { bindings, stages } = readJson(path.join(to, 'leyman/main/lifecycle.json'));
    const run = new Set([
        ...Object.keys(bindings),
        ...Object.entries(stages).flatMap(([stage, { hooks = [] }]) => [
            stage,
            `${stage}:_`,
            ...hooks.map(hook => `${stage}:${hook}`),
        ]),
    ]);
    return [
        ...Object.keys(bindings)
            .filter(name => !Object.hasOwn(targetDefaults, name))
            .map(name => `lifecycle.json: binds ${name}, which has no target default`),
        ...Object.keys(targetDefaults)
            .filter(name => !run.has(name))
            .map(name => `nx.json ${name}: no stage of lifecycle.json runs it`),
    ];
};

const projectTargetProblems = ({ targetDefaults }, to) => {
    const { targets } = readJson(path.join(to, 'leyman/main/project.json'));
    return Object.entries(targets)
        .filter(
            ([name, target]) =>
                !Object.hasOwn(targetDefaults, name) && Object.keys(target).length === 0
        )
        .map(([name]) => `leyman/main/project.json: ${name} has no definition`);
};

const catalogProblems = (files, to) => {
    const text = readFileSync(path.join(to, 'pnpm-workspace.yaml'), 'utf8');
    const problems = [];
    for (const [catalog, names] of catalogReferences(files, to)) {
        for (const name of names) {
            const listed = text
                .split('\n')
                .some(line => /^\s/v.test(line) && entryName(line) === name);
            if (!listed) {
                problems.push(
                    `pnpm-workspace.yaml: no ${catalog || 'default'} catalog entry for ${name}`
                );
            }
        }
    }
    return problems;
};

// PointAtNpm gives a fork an npm range for each workspace package it doesn't take, which can't install for one that is
// never published: such a dependency belongs in `repoOnlyDependencies` (or a condition the fork didn't ask for)
const unpublishedDependencyProblems = (files, to) => {
    const privateNames = new Set(
        packageJsons(listFiles())
            .map(file => readJson(path.join(workspaceRoot, file)))
            .filter(packageJson => packageJson.private === true)
            .map(({ name }) => name)
    );
    const taken = new Set(packageJsons(files).map(file => readJson(path.join(to, file)).name));
    return packageJsons(files).flatMap(file =>
        dependencyRanges(readJson(path.join(to, file)))
            .filter(({ name }) => privateNames.has(name) && !taken.has(name))
            .map(
                ({ field, name }) =>
                    `${file}: ${field} has ${name}, a private package of this repo that a fork can't install from npm: add it to repoOnlyDependencies`
            )
    );
};

const patchProblems = to =>
    readFileSync(path.join(to, 'pnpm-workspace.yaml'), 'utf8')
        .matchAll(/: (?<patch>patches\/\S+)$/gmv)
        .map(({ groups }) => groups.patch)
        .filter(patch => !existsSync(path.join(to, patch)))
        .map(patch => `pnpm-workspace.yaml: patch ${patch} wasn't taken`)
        .toArray();

// The specifiers a module imports, statically or not, in the forms this repo's formatter leaves them in
const importedSpecifiers = text =>
    text
        .matchAll(/(?:\bfrom |^import )'(?<fixed>[^\n']+)';$|\bimport\('(?<dynamic>[^\n']+)'\)/gmv)
        .map(({ groups }) => groups.fixed ?? groups.dynamic)
        .toArray();

// `@scope/name/file` is in the package `@scope/name`
const packageOf = specifier => specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');

// Whatever a script imports must have come along: a file beside it, or a package its own package.json declares. A build
// (`dist/`) only exists once the fork runs one
const importProblems = (files, to) => {
    const declaredIn = new Map(
        packageJsons(files).map(file => {
            const packageJson = readJson(path.join(to, file));
            const names = dependencyRanges(packageJson).map(({ name }) => name);
            return [path.posix.dirname(file), new Set([...names, packageJson.name])];
        })
    );
    const declaredBy = file => {
        let directory = path.posix.dirname(file);
        while (directory !== '.' && !declaredIn.has(directory)) {
            directory = path.posix.dirname(directory);
        }
        return declaredIn.get(directory) ?? new Set();
    };
    return files
        .filter(file => /\.[cm]?js$/v.test(file))
        .flatMap(file =>
            importedSpecifiers(readFileSync(path.join(to, file), 'utf8'))
                .filter(specifier => !/^\.{1,2}\/(?:\.\.\/)*dist\//v.test(specifier))
                .filter(specifier =>
                    specifier.startsWith('.')
                        ? !existsSync(path.join(to, path.dirname(file), specifier))
                        : !isBuiltin(specifier) && !declaredBy(file).has(packageOf(specifier))
                )
                .map(specifier => `${file}: imports ${specifier}, which the fork doesn't have`)
        );
};

// A path into `node_modules` only exists after an install, which this check never does
const relativePathProblems = (files, to) =>
    files
        .filter(file => /(?:^|\/)(?:biome|tsconfig[\w.]*|project|nx)\.json$/v.test(file))
        .flatMap(file => {
            const {
                $schema: schema,
                extends: parent,
                references = [],
            } = readJson(path.join(to, file));
            return [schema, parent, ...references.map(reference => reference.path)]
                .filter(
                    relative =>
                        typeof relative === 'string' &&
                        relative.startsWith('.') &&
                        !relative.includes('node_modules')
                )
                .filter(relative => !existsSync(path.join(to, path.dirname(file), relative)))
                .map(relative => `${file}: names ${relative}, which the fork doesn't have`);
        });

// Every relative link in what a fork takes must lead somewhere in it: `apply` points the rest upstream, so one left is
// broken here too
const linkProblems = (files, to) =>
    markdownFiles(files).flatMap(file => {
        const problems = [];
        mapLinks(readFileSync(path.join(to, file), 'utf8'), link => {
            const { resolved } = resolveLink(file, link);
            if (
                isRelativeLink(link) &&
                (resolved.startsWith('..') || !existsSync(path.join(to, resolved)))
            ) {
                problems.push(`${file}: links to ${link}, which doesn't exist`);
            }
            return link;
        });
        return problems;
    });

/**
 * Inspects an applied fork without installing or running anything: whatever it names must have come along.
 *
 * @param options - required
 * @param options.conditions - condition tags the fork asked for
 * @param options.files - files `apply` copied
 * @param options.to - directory `apply` wrote to
 * @returns one message per problem
 */
export const inspect = ({ conditions = [], files, to }) => {
    const manifest = readManifest();
    const requested = new Set(conditions);
    const stripped = new Set(
        Object.entries(manifest.nx.namedInputs)
            .filter(([condition]) => !requested.has(condition))
            .flatMap(([, names]) => names)
    );
    const nxJson = readJson(path.join(to, 'nx.json'));
    return [
        ...dependsOnProblems(nxJson),
        ...targetFileProblems(nxJson, to),
        ...targetGlobProblems(nxJson, to),
        ...namedInputProblems(nxJson, stripped),
        ...pluginProblems(nxJson, to),
        ...bindingProblems(nxJson, to),
        ...projectTargetProblems(nxJson, to),
        ...catalogProblems(files, to),
        ...unpublishedDependencyProblems(files, to),
        ...patchProblems(to),
        ...importProblems(files, to),
        ...relativePathProblems(files, to),
        ...linkProblems(files, to),
    ];
};

const main = () => {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: {
            fork: { type: 'string' },
            package: { multiple: true, type: 'string' },
            to: { type: 'string' },
            with: { type: 'string' },
        },
    });
    if (positionals[0] === 'render') {
        writeFileSync(skillFile, renderSkill());
        return;
    }
    if (positionals[0] === 'drift' && values.fork !== undefined) {
        printDrift(drift(path.resolve(values.fork)));
        return;
    }
    if (positionals[0] === 'resync' && values.fork !== undefined) {
        const { from, to } = resync(path.resolve(values.fork));
        console.log(`Recorded ${values.fork} as caught up: ${from} to ${to}`);
        return;
    }
    if (positionals[0] !== 'apply' || values.to === undefined) {
        throw new Error(
            'Usage: fork-manifest.mjs render | apply --to <dir> [--with go,rust,...] [--package <path>]... | drift --fork <dir> | resync --fork <dir>'
        );
    }
    const conditions = values.with?.split(',') ?? [];
    const { files, skipped } = apply({
        conditions,
        extraPackages: values.package,
        to: path.resolve(values.to),
    });
    console.log(`Copied ${files.length} files to ${values.to}`);
    for (const { path: entryPath, when } of skipped) {
        console.log(`Skipped ${entryPath}: needs \`${when}\``);
    }
};

if (process.argv[1] === import.meta.filename) {
    main();
}
