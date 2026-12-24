import type { GeneratorCallback, PluginConfiguration, Tree } from '@nx/devkit';
import type { TargetName } from '#internal/lib/options.js';
import type { WorkspaceVersions } from '#internal/lib/versions.js';
import { lstat, mkdir, symlink } from 'node:fs/promises';
import Path from 'node:path';
import { installPackagesTask, readJson, readNxJson, runTasksInSerial, writeJson } from '@nx/devkit';
import semver from 'semver';
import { parseDocument, stringify } from 'yaml';
import { resolveOptions } from '#internal/lib/options.js';
import { name as pluginName } from '#internal/lib/plugin.js';
import { assertOptions } from '#internal/lib/schema.js';
import { readWorkspaceVersions, resolveVersion } from '#internal/lib/versions.js';

/**
 * What the `init` generator sets up.
 */
export interface InitGeneratorOptions {
    /**
     * Wire the targets' order with nx-lifecycle.
     *
     * @default true
     */
    readonly lifecycle?: boolean;
    /**
     * Have pnpm link the skills the framework's packages ship into `.agents/skills`, approved in `pnpm-workspace.yaml`,
     * and link `.claude/skills` to `.agents/skills`, so coding agents read the skills of the versions installed.
     *
     * @default true
     */
    readonly skill?: boolean;
    /**
     * Don't install dependencies afterwards.
     *
     * @default false
     */
    readonly skipInstall?: boolean;
}

/**
 * The stages the plugin's targets run in, as nx-lifecycle options: install, prepare (generate, format), check (lint),
 * build (run, post, sync), test (compile, fixtures, run, report) and verify.
 */
export const lifecycleStages = {
    install: { dependsOn: ['^build'] },
    prepare: { hooks: ['generate', 'format'], dependsOn: ['install'] },
    check: { hooks: ['lint'], dependsOn: ['^build', 'prepare', 'build'] },
    build: { hooks: ['run', 'post', 'sync'], dependsOn: ['^build', 'prepare'] },
    test: { hooks: ['compile', 'fixtures', 'run', 'report'], dependsOn: ['build'] },
    verify: { dependsOn: ['check', 'test'] },
} as const;

/**
 * The stage hook each of the plugin's targets is bound to.
 */
export const lifecycleBindings = {
    biome: 'prepare:format',
    eslint: 'check:lint',
    'check-package': 'check:lint',
    'update-ts-references': 'prepare:generate',
    tsc: 'build:run',
    'tsc-test': 'test:compile',
    'mocha-unit-test': 'test:run',
    'mocha-integration-test': 'test:run',
    'vitest-unit-test': 'test:run',
    'coverage-report': 'test:report',
    'sync-injected': 'build:sync',
} as const satisfies Record<TargetName, string>;

const lifecyclePlugin = 'nx-lifecycle/plugin';

/**
 * Packages the workspace root installs: Nx resolves plugins from it, and the targets run check-package, `tsc` and Nx's
 * TypeScript sync generator from it.
 *
 * `@typescript/native` is TypeScript 7, the `tsc` the targets run. TypeScript 7's compiler API is a new one, so `typescript`
 * is TypeScript 6 (the version this plugin was published with is `npm:@typescript/typescript6`), for the tools that load
 * it as a library: Nx itself, a peer of which it is, and its TypeScript sync generator. Without it, pnpm gives Nx
 * `@typescript/native` as its `typescript`, and every Nx command fails.
 */
const rootDependencies = [
    pluginName,
    '@biomejs/biome',
    '@leyman/check-package',
    '@leyman/configs',
    '@nx/js',
    '@typescript/native',
    'typescript',
] as const;

/**
 * What `lifecycle` installs besides: nx-lifecycle, and the peer dependency of it that a workspace may not have.
 */
const lifecycleDependencies = ['@nx/devkit', 'nx-lifecycle'] as const;

/**
 * The packages that publish TypeScript 6 under a version of 6: `typescript` itself, and the alias package
 * `@typescript/typescript6`.
 */
const typeScript6Packages = new Set(['typescript', '@typescript/typescript6']);

/**
 * Whether a `typescript` dependency installs only TypeScript 6: a range of 6.x (prereleases included), of `typescript`
 * or as an `npm:` alias of one of {@link typeScript6Packages}. A `catalog:` range is read from that catalog. Anything
 * else, such as `*`, which pnpm resolves to the newest TypeScript, doesn't.
 *
 * @param range - the root's `typescript` range
 * @param versions - the workspace's catalogs
 * @returns `true` when every version it allows is TypeScript 6
 */
const isTypeScript6 = (range: string, versions: WorkspaceVersions): boolean => {
    const catalog = /^catalog:(?<name>.*)$/v.exec(range)?.groups?.name;
    const declared =
        catalog === undefined ? range : versions.catalogs[catalog || 'default']?.typescript;
    if (declared === undefined) {
        return false;
    }
    const alias = /^npm:(?<name>(?:@[^\/@]+\/)?[^@]+)@(?<version>.+)$/v.exec(declared)?.groups;
    const [name, version] = alias ? [alias.name!, alias.version!] : ['typescript', declared];
    return (
        typeScript6Packages.has(name) &&
        semver.validRange(version) !== null &&
        semver.subset(version, '>=6.0.0-0 <7.0.0-0', { includePrerelease: true })
    );
};

/**
 * Packages whose install scripts pnpm needs a decision on. Neither needs it: each installs its platform's native binary
 * as an optional dependency.
 */
const skippedBuilds = ['@swc/core', 'nx'] as const;

/**
 * The framework's packages that ship skills for coding agents, which pnpm links once approved.
 */
const skilledPackages = [
    '@leyman/configs',
    '@leyman/eslint-config',
    'mocha-chain',
    'nx-lifecycle',
] as const;

const skillsSettings = `# Where pnpm links the skills that approved dependencies ship. .claude/skills is a link to it, for Claude Code
skills:
  dirs:
    - .agents/skills
`;

/**
 * Links `.claude/skills`, the only skills Claude Code reads, to `.agents/skills`, which other agents read and pnpm links
 * skills into. A `.claude/skills` already there is the workspace's own, and left alone.
 *
 * @param root - the workspace root
 */
const linkClaudeSkills = async (root: string): Promise<void> => {
    await mkdir(Path.join(root, '.agents/skills'), { recursive: true });
    const claudeSkills = Path.join(root, '.claude/skills');
    try {
        await lstat(claudeSkills);
    } catch {
        await mkdir(Path.dirname(claudeSkills), { recursive: true });
        await symlink('../.agents/skills', claudeSkills);
    }
};

const pluginOf = (entry: PluginConfiguration): string =>
    typeof entry === 'string' ? entry : entry.plugin;

const injectSettings = `# Install workspace dependencies as copies of their published files, like a package from the registry.
# Builds keep the copies current (\`sync-injected\`).
injectWorkspacePackages: true
`;
const dedupeSettings = `# Otherwise pnpm symlinks to the source again whenever peers allow it
dedupeInjectedDeps: false
`;

/**
 * What the targets write that is never committed: installs, build and test output, coverage, what `sync-injected`
 * records, and Nx's cache.
 */
const ignoredPaths = [
    'node_modules',
    'dist',
    'dist-test',
    '/.coverage',
    '/.package-surface',
    '/.nx/cache',
    '/.nx/workspace-data',
] as const;

/**
 * Adds each of {@link ignoredPaths} that `.gitignore` lacks, creating it if need be. check-package reads it too, for
 * the files a package doesn't publish.
 *
 * @param tree - Nx's view of the files
 */
const ignoreOutputs = (tree: Tree): void => {
    const gitignore = tree.read('.gitignore', 'utf8') ?? '';
    const lines = new Set(gitignore.split('\n').map(line => line.trim()));
    const missing = ignoredPaths.filter(path => !lines.has(path));
    if (missing.length === 0) {
        return;
    }
    const separator = gitignore === '' || gitignore.endsWith('\n') ? '' : '\n';
    const added = missing.map(path => `${path}\n`).join('');
    tree.write('.gitignore', `${gitignore}${separator}${added}`);
};

/**
 * Sets `pnpm-workspace.yaml` up, leaving alone what it sets already: has pnpm install workspace packages as copies,
 * which `sync-injected` keeps current (`injectWorkspacePackages` and `dedupeInjectedDeps`), and skip the install
 * scripts of the packages the targets run, which it otherwise fails on (`allowBuilds`). With `shouldLinkSkills`, also
 * links the skills the framework's packages ship into `.agents/skills` (`skills.dirs`, and `permissions` approving them).
 *
 * @param tree - Nx's view of the files
 * @param shouldLinkSkills - whether pnpm links the framework's skills
 */
const configurePnpm = (tree: Tree, shouldLinkSkills: boolean): void => {
    const yaml = tree.read('pnpm-workspace.yaml', 'utf8');
    if (yaml === null) {
        return;
    }
    const document = parseDocument(yaml);
    const missingBuilds = skippedBuilds.filter(name => !document.hasIn(['allowBuilds', name]));
    const hasAllowBuilds = document.has('allowBuilds');
    const hasPermissions = document.has('permissions');
    const missingSkills = shouldLinkSkills
        ? skilledPackages.filter(name => !document.hasIn(['permissions', name]))
        : [];
    // Entries for a map the file has go into it; otherwise the map is added below, with a comment
    const buildsToSet = hasAllowBuilds ? missingBuilds : [];
    const skillsToSet = hasPermissions ? missingSkills : [];
    for (const name of buildsToSet) {
        document.setIn(['allowBuilds', name], false);
    }
    for (const name of skillsToSet) {
        document.setIn(['permissions', name], { skills: true });
    }
    const updated =
        buildsToSet.length + skillsToSet.length > 0
            ? document.toString({ singleQuote: true })
            : yaml;
    const permissions = Object.fromEntries(missingSkills.map(name => [name, { skills: true }]));
    const allowBuilds = Object.fromEntries(missingBuilds.map(name => [name, false]));
    const added = [
        ...(document.has('injectWorkspacePackages') ? [] : [injectSettings]),
        ...(document.has('dedupeInjectedDeps') ? [] : [dedupeSettings]),
        ...(hasAllowBuilds
            ? []
            : [
                  `# Install scripts of the packages the targets run, which they don't need\n${stringify(
                      { allowBuilds },
                      { singleQuote: true }
                  )}`,
              ]),
        ...(shouldLinkSkills && !document.has('skills') ? [skillsSettings] : []),
        ...(hasPermissions || missingSkills.length === 0
            ? []
            : [
                  `# The skills the framework's packages ship for coding agents\n${stringify(
                      { permissions },
                      { singleQuote: true }
                  )}`,
              ]),
    ];
    if (updated === yaml && added.length === 0) {
        return;
    }
    const separator = updated === '' || updated.endsWith('\n') ? '' : '\n';
    tree.write('pnpm-workspace.yaml', `${updated}${separator}${added.join('')}`);
};

/**
 * Nx generator setting an Nx workspace up for the plugin: adds it (and nx-lifecycle, with stages and bindings for its
 * targets) to `nx.json`, installs it and the tools its targets run at the root, extends the shared Biome config, writes
 * a root `tsconfig.json`, has pnpm inject workspace packages and skip install scripts the targets don't need, ignores
 * what the targets write in `.gitignore`, and has pnpm link the skills of the framework's packages for coding agents. Run by `nx add @leyman/nx-plugin`.
 * Leaves alone what is already set.
 *
 * @param tree - Nx's view of the files
 * @param options - what to set up
 * @returns the task installing dependencies, unless `skipInstall`
 * @rejects {Error} when the plugin's options in `nx.json` are invalid, or the root's `typescript` would be anything but
 * TypeScript 6
 */
const initGenerator = async (
    tree: Tree,
    options: InitGeneratorOptions = {}
): Promise<GeneratorCallback | undefined> => {
    const { lifecycle = true, skill = true } = options;
    const nxJson = readNxJson(tree) ?? {};
    const plugins = [...(nxJson.plugins ?? [])];
    const existing = plugins.find(entry => pluginOf(entry) === pluginName);
    if (existing === undefined) {
        // The package generator writes ESM-only packages
        plugins.push({ plugin: pluginName, options: { checkPackage: { profile: 'esm-only' } } });
    }
    const pluginOptions: unknown = typeof existing === 'object' ? (existing.options ?? {}) : {};
    assertOptions(pluginOptions, 'nx.json');
    const resolved = resolveOptions(pluginOptions);
    if (lifecycle && plugins.every(entry => pluginOf(entry) !== lifecyclePlugin)) {
        const bindings = Object.entries(lifecycleBindings).flatMap(
            ([target, hook]): [string, string][] => {
                const targetOptions = resolved.targets[target as TargetName];
                return targetOptions === false ? [] : [[targetOptions.name, hook]];
            }
        );
        plugins.push({
            plugin: lifecyclePlugin,
            options: {
                stages: lifecycleStages,
                bindings: Object.fromEntries(bindings),
                // Bound for every target the plugin has, before any project defines them
                allowUnusedBindings: true,
            },
        });
    }
    // Every dependency is in package.json, so Nx reads the graph from there alone. Analysing imports adds nothing but an
    // edge from a package whose tests import it by name to its injected copy, which Nx hashes over every file of the
    // package, so editing its tests or README would rerun every target of it and its dependents.
    const jsPluginConfig = { analyzeSourceFiles: false, ...nxJson.pluginsConfig?.['@nx/js'] };
    writeJson(tree, 'nx.json', {
        ...nxJson,
        pluginsConfig: { ...nxJson.pluginsConfig, '@nx/js': jsPluginConfig },
        plugins,
    });

    const versions = await readWorkspaceVersions(tree);
    const packageJson = readJson<{ devDependencies?: Record<string, string> }>(
        tree,
        'package.json'
    );
    const devDependencies = { ...packageJson.devDependencies };
    for (const dependency of [...rootDependencies, ...(lifecycle ? lifecycleDependencies : [])]) {
        devDependencies[dependency] ??= resolveVersion(dependency, versions);
    }
    // The workspace's own `typescript` may be TypeScript 7, which Nx can't load. Rather than give the root a version
    // the workspace doesn't use, or change one it set, init stops and says what to set.
    const typescript = devDependencies.typescript!;
    if (!isTypeScript6(typescript, versions)) {
        const from = typescript.startsWith('catalog:') ? ' (from the pnpm catalog)' : '';
        throw new Error(
            `Nx loads typescript as a library, which TypeScript 7 can't be yet, so the workspace root needs TypeScript 6, but its typescript would be "${typescript}"${from}. Set devDependencies.typescript in the root package.json to TypeScript 6, such as "npm:@typescript/typescript6@^6.0.0", and run init again.`
        );
    }
    writeJson(tree, 'package.json', { ...packageJson, devDependencies });

    if (!tree.exists('biome.json') && !tree.exists('biome.jsonc')) {
        writeJson(tree, 'biome.json', {
            $schema: './node_modules/@biomejs/biome/configuration_schema.json',
            extends: ['@leyman/configs/biome.base.json'],
        });
    }
    // Nx's TypeScript sync generator keeps its references to every package
    if (!tree.exists('tsconfig.json')) {
        writeJson(tree, 'tsconfig.json', { files: [], references: [] });
    }
    configurePnpm(tree, skill);
    ignoreOutputs(tree);

    const tasks: GeneratorCallback[] = [
        ...(options.skipInstall === true ? [] : [installPackagesTask.bind(undefined, tree)]),
        // Nx's tree can't hold a link, so the links are made on disk once it is written
        ...(skill ? [linkClaudeSkills.bind(undefined, tree.root)] : []),
    ];
    return tasks.length === 0 ? undefined : runTasksInSerial(...tasks);
};
export default initGenerator;
