// Checks how the workspace's packages take their dependencies, and what pnpm-workspace.yaml and pending changesets say
// about them:
//
// - Nothing depends on a published copy of a package in this workspace. `disallowWorkspaceCycles` fails an install on a
//   cycle between workspace packages, but a copy from npm isn't part of the workspace, so it would hide one. It would
//   also test against an old build of the package, not the current one.
// - Every other dependency takes its version from a catalog (`catalog:`), so the workspace uses one version of each.
//   Peer dependencies are exempt: a published range is the point of a peer.
// - A published package's peer dependency never comes from a catalog, or from a bare `workspace:^`, `workspace:~` or
//   `workspace:*`. Its range is the oldest version the package's users may install, so it is written out at the lowest
//   version the package works with (`workspace:^2.4.0` for a package in this workspace; `lowest-suites` in
//   `e2e/published-entrypoints` tests third-party ones), while a catalog's rises with every bump and a bare
//   `workspace:` one with every release of the peer, for no reason of the package's.
// - A published package only depends on published ones, development aside. pnpm refuses to pack it otherwise, but only
//   at the release, or in whichever test packs it.
// - A peer dependency is also a devDependency: `autoInstallPeers: false` leaves it uninstalled otherwise, so the
//   package's own build and tests wouldn't have it.
// - Every named catalog is one of `namedCatalogs` below.
// - Every catalog entry is used, by a package or an override, so none is bumped for nothing.
// - `storeDir` isn't set: it takes precedence over `pnpm_config_store_dir`, which Dagger and the devcontainer each
//   set to their own store, so it would split the store.
// - A demo is private.
// - A pending changeset names only packages in the workspace that are published. `changeset version` fails on one it
//   doesn't know, and would version and write a changelog for a private one. Each bump is `patch`, `minor`, `major` or
//   `none`, as it also fails on any other.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { visibleFiles } from './visible-files.mjs';
import { workspacePackages } from './workspace-packages.mjs';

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
    // For BentoCache's peer range: ioredis 5, while the rest of the workspace is on 6
    /^ioredis-5$/v,
    // `@types/node` for a published package's support floor (see Support floors in the TypeScript skill)
    /^node-\d+$/v,
    // TypeScript's next release, for the packages trying it ahead of the stable `catalog:`
    /^typescript-next$/v,
];

const workspaceYaml =
    parse(readFileSync(path.join(workspaceRoot, 'pnpm-workspace.yaml'), 'utf8')) ?? {};
const { files } = visibleFiles(workspaceRoot);
const packages = workspacePackages(workspaceRoot, files).map(({ directory, json }) => ({
    file: `${directory}/package.json`,
    json,
}));
const workspaceNames = new Set(packages.map(({ json }) => json.name));
const privateNames = new Set(
    packages.filter(({ json }) => json.private).map(({ json }) => json.name)
);

// A version that publishes as whatever is current: a catalog's, or a workspace package's at release
const isFloatingPeer = version =>
    version.startsWith('catalog:') || /^workspace:[*^~]?$/v.test(version);

const aliasTarget = version => /^npm:(?<name>@?[^@]+)/v.exec(version)?.groups?.name;

const catalogKey = (catalogName, name) => `${catalogName || 'default'} ${name}`;
const catalogName = version => version.slice('catalog:'.length);

const publishedCopies = [];
const problems = [];
const usedEntries = new Set();

for (const { file, json } of packages) {
    for (const field of dependencyFields) {
        const dependencies = Object.entries(json[field] ?? {});
        for (const [name, version] of dependencies) {
            if (version.startsWith('catalog:')) {
                usedEntries.add(catalogKey(catalogName(version), name));
            }
            if (field !== 'devDependencies' && !json.private && privateNames.has(name)) {
                problems.push(
                    `${file}: ${field} has ${name}, which is private, so nobody could install this package`
                );
            }
            const isPublishedCopy = workspaceNames.has(name) && !version.startsWith('workspace:');
            if (isPublishedCopy || workspaceNames.has(aliasTarget(version))) {
                publishedCopies.push(`${file}: ${field} has ${name}: ${version}`);
            } else if (field === 'peerDependencies' && !json.private && isFloatingPeer(version)) {
                problems.push(
                    `${file}: peerDependencies has ${name}: ${version}. A published peer range is the oldest version its users may install, and this one rises with every catalog bump or release, so write out the lowest range the package works with (workspace:^<version> for a workspace package)`
                );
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
    if (file.startsWith('demos/') && json.private !== true) {
        problems.push(`${file}: a demo is never published, so it sets "private": true`);
    }
}

const { catalog, catalogs = {}, overrides = {} } = workspaceYaml;
// What the overrides that use a catalog replace, as `parent>name` or `name@range`
const catalogOverrides = Object.entries(overrides)
    .filter(([, version]) => version.startsWith('catalog:'))
    .map(([selector]) => selector);
const isOverridden = name =>
    catalogOverrides.some(
        selector =>
            selector === name || selector.endsWith(`>${name}`) || selector.startsWith(`${name}@`)
    );
const catalogEntries = [['', catalog], ...Object.entries(catalogs)].flatMap(
    ([inCatalog, entries]) =>
        Object.entries(entries ?? {}).map(([name, version]) => ({
            where: inCatalog ? `catalog ${inCatalog}` : 'catalog',
            key: catalogKey(inCatalog, name),
            name,
            version,
        }))
);
for (const { where, key, name, version } of catalogEntries) {
    if (!usedEntries.has(key) && !isOverridden(name)) {
        problems.push(`pnpm-workspace.yaml: ${where} has ${name}, which nothing uses`);
    }
    if (workspaceNames.has(name) || workspaceNames.has(aliasTarget(version))) {
        publishedCopies.push(`pnpm-workspace.yaml: ${where} has ${name}: ${version}`);
    }
}

for (const name of Object.keys(catalogs)) {
    if (namedCatalogs.every(pattern => !pattern.test(name))) {
        problems.push(
            `pnpm-workspace.yaml: catalogs has ${name}. Use the default catalog, so every package gets the same version`
        );
    }
}

if (Object.hasOwn(workspaceYaml, 'storeDir')) {
    problems.push(
        'pnpm-workspace.yaml: storeDir is set, which overrides the pnpm_config_store_dir Dagger and the devcontainer set'
    );
}

const bumpTypes = new Set(['patch', 'minor', 'major', 'none']);
const changesets = files.filter(file => /^\.changeset\/(?!README\.md$)[^\/]+\.md$/v.test(file));
for (const file of changesets) {
    // The frontmatter: a mapping of package names to bump types
    const [, frontmatter = ''] = readFileSync(path.join(workspaceRoot, file), 'utf8').split(
        /^---$/mv,
        2
    );
    const bumps = Object.entries(parse(frontmatter) ?? {});
    for (const [name, bump] of bumps) {
        if (!bumpTypes.has(bump)) {
            problems.push(
                `${file}: ${name} has the bump ${bump}, not ${[...bumpTypes].join(', ')}`
            );
        }
        if (!workspaceNames.has(name)) {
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
