// Checks how the workspace's packages take their dependencies, and what pnpm-workspace.yaml and pending changesets say
// about them:
//
// - Nothing depends on a published copy of a package in this workspace. `disallowWorkspaceCycles` fails an install on a
//   cycle between workspace packages, but a copy from npm isn't part of the workspace, so it would hide one. It would
//   also test against an old build of the package, not the current one.
// - Every other dependency takes its version from a catalog (`catalog:`), so the workspace uses one version of each.
//   Peer dependencies are exempt: a published range is the point of a peer.
// - A peer dependency is also a devDependency: `autoInstallPeers: false` leaves it uninstalled otherwise, so the
//   package's own build and tests wouldn't have it.
// - Every named catalog is one of `namedCatalogs` below.
// - `storeDir` isn't set: it takes precedence over `pnpm_config_store_dir`, which Dagger and the devcontainer each
//   set to their own store, so it would split the store.
// - A demo is private.
// - A pending changeset names only packages in the workspace that are published. `changeset version` fails on one it
//   doesn't know, and would version and write a changelog for a private one.

import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const dependencyFields = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
];

// The catalogs besides the default, each for a version that must differ from it
const namedCatalogs = [
    // The rules `@leyman/eslint-config` turns on, with ranges that take patches only
    /^eslint-rules$/v,
    // `@types/node` for a published package's support floor (see Support floors in the TypeScript skill)
    /^node-\d+$/v,
    // TypeScript's next release, for the packages trying it ahead of the stable `catalog:`
    /^typescript-next$/v,
];

const workspaceYaml = readFileSync(path.join(workspaceRoot, 'pnpm-workspace.yaml'), 'utf8');
const lines = workspaceYaml.split('\n');

// Each line of a top-level section of the YAML, which is simple enough to not need a parser
const sectionLines = name => {
    const start = lines.indexOf(`${name}:`);
    if (start === -1) {
        return [];
    }
    const end = lines.findIndex((line, i) => i > start && /^[^\s#]/v.test(line));
    return lines.slice(start + 1, end === -1 ? undefined : end);
};

const patterns = sectionLines('packages')
    .map(line => /^\s*- '?(?<pattern>[^\s']+)'?$/v.exec(line)?.groups?.pattern)
    .filter(pattern => pattern !== undefined);
const isIncluded = file =>
    file.split(path.sep).every(part => part !== 'node_modules' && part !== 'test');

const packageFiles = patterns
    .filter(pattern => !pattern.startsWith('!'))
    .flatMap(pattern => globSync(`${pattern}/package.json`, { cwd: workspaceRoot }))
    .filter(file => isIncluded(file));
const packages = packageFiles.map(file => ({
    file,
    json: JSON.parse(readFileSync(path.join(workspaceRoot, file), 'utf8')),
}));
const workspaceNames = new Set(packages.map(({ json }) => json.name));
const privateNames = new Set(
    packages.filter(({ json }) => json.private).map(({ json }) => json.name)
);

const aliasTarget = version => /^npm:(?<name>@?[^@]+)/v.exec(version)?.groups?.name;

const publishedCopies = [];
const problems = [];

for (const { file, json } of packages) {
    for (const field of dependencyFields) {
        const dependencies = Object.entries(json[field] ?? {});
        for (const [name, version] of dependencies) {
            const isPublishedCopy = workspaceNames.has(name) && !version.startsWith('workspace:');
            if (isPublishedCopy || workspaceNames.has(aliasTarget(version))) {
                publishedCopies.push(`${file}: ${field} has ${name}: ${version}`);
            } else if (
                field !== 'peerDependencies' &&
                !version.startsWith('catalog:') &&
                !version.startsWith('workspace:')
            ) {
                problems.push(
                    `${file}: ${field} has ${name}: ${version}. Add it to the catalog and use catalog:`
                );
            }
        }
    }
    const devDependencies = json.devDependencies ?? {};
    const peers = Object.keys(json.peerDependencies ?? {});
    for (const name of peers) {
        if (!Object.hasOwn(devDependencies, name)) {
            problems.push(`${file}: peerDependencies has ${name}, which devDependencies doesn't`);
        }
    }
    if (file.split(path.sep)[0] === 'demos' && json.private !== true) {
        problems.push(`${file}: a demo is never published, so it sets "private": true`);
    }
}

const catalogLines = [...sectionLines('catalog'), ...sectionLines('catalogs')];
for (const line of catalogLines) {
    const entry = /^\s+'?(?<name>[^\s#':]+)'?:\s+(?<version>\S+)/v.exec(line)?.groups;
    if (
        entry &&
        (workspaceNames.has(entry.name) || workspaceNames.has(aliasTarget(entry.version)))
    ) {
        publishedCopies.push(`pnpm-workspace.yaml: catalog has ${entry.name}: ${entry.version}`);
    }
}

for (const line of sectionLines('catalogs')) {
    const name = /^ {2}'?(?<name>[^\s#':]+)'?:\s*$/v.exec(line)?.groups?.name;
    if (name !== undefined && namedCatalogs.every(pattern => !pattern.test(name))) {
        problems.push(
            `pnpm-workspace.yaml: catalogs has ${name}. Use the default catalog, so every package gets the same version`
        );
    }
}

if (lines.some(line => /^storeDir\s*:/v.test(line))) {
    problems.push(
        'pnpm-workspace.yaml: storeDir is set, which overrides the pnpm_config_store_dir Dagger and the devcontainer set'
    );
}

const changesets = globSync('.changeset/*.md', { cwd: workspaceRoot }).filter(
    file => path.basename(file) !== 'README.md'
);
for (const file of changesets) {
    const [, frontmatter = ''] = readFileSync(path.join(workspaceRoot, file), 'utf8').split(
        /^---$/mv,
        2
    );
    for (const line of frontmatter.split('\n')) {
        const name = /^(?<name>[^:]+):\s*(?:major|minor|none|patch)$/v
            .exec(line.trim())
            ?.groups?.name.replaceAll(/^["']|["']$/gv, '');
        if (name !== undefined && !workspaceNames.has(name)) {
            problems.push(`${file}: names ${name}, which isn't a package in the workspace`);
        } else if (privateNames.has(name)) {
            problems.push(`${file}: names ${name}, which is private and needs no changeset`);
        }
    }
}

if (publishedCopies.length > 0) {
    console.error(
        'These depend on a published copy of a workspace package. Use workspace:^ instead:'
    );
    for (const problem of publishedCopies) {
        console.error(`  ${problem}`);
    }
    process.exitCode = 1;
}
if (problems.length > 0) {
    console.error('These break how the workspace takes its dependencies:');
    for (const problem of problems) {
        console.error(`  ${problem}`);
    }
    process.exitCode = 1;
}
