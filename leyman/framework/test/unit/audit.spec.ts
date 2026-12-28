import type { AuditReport, CheckResult, Packument } from '@leyman/framework';
import type { Files } from '#test/lib/repo.js';
import { mkdir } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { audit, AuditError } from '@leyman/framework';
import { afterEach, suite, test } from 'mocha-chain';
import { fullRepo, writeRepo } from '#test/lib/repo.js';

// 2026-11-20T12:00:00Z
const now = 1_795_176_000_000;
const msPerDay = 86_400_000;

/**
 * A packument of `@leyman/configs` alone, published as many days before {@link now} as each version gives.
 *
 * @param latest - its `latest` version
 * @param ages - each version's age in days
 * @returns the packument function an audit takes
 */
const registry =
    (latest: string, ages: Readonly<Record<string, number>>) =>
    async (name: string): Promise<Packument | undefined> =>
        name === '@leyman/configs'
            ? {
                  'dist-tags': { latest },
                  versions: Object.fromEntries(Object.keys(ages).map(version => [version, {}])),
                  time: Object.fromEntries(
                      Object.entries(ages).map(([version, days]) => {
                          const published = new Date(now - days * msPerDay);
                          return [version, published.toISOString()];
                      })
                  ),
              }
            : undefined;

const packument = registry('0.2.0', { '0.1.9': 30, '0.2.0': 10 });

const problemsOf = (report: AuditReport): Record<string, readonly string[]> =>
    Object.fromEntries(
        report.checks
            .filter(({ problems }) => problems.length > 0)
            .map(({ id, problems }) => [id, problems])
    );

const skippedOf = (report: AuditReport): Record<string, string> =>
    Object.fromEntries(
        report.checks.flatMap(({ id, skipped }) => (skipped === undefined ? [] : [[id, skipped]]))
    );

suite('audit', () => {
    const removes: (() => Promise<void>)[] = [];
    const tracked = async (files: Files, base?: Files): Promise<string> => {
        const repo = await writeRepo(files, base);
        removes.push(repo.remove);
        return repo.root;
    };
    const auditRepo = async (files: Files, base?: Files): Promise<AuditReport> =>
        audit({ cwd: await tracked(files, base), packument, now });

    test('Names the file it cannot use, and what is wrong with it', async () => {
        const unusable: readonly (readonly [files: Files, problem: RegExp])[] = [
            [{ 'package.json': '{ "name": }' }, /^package\.json is not valid JSON$/v],
            [{ 'nx.json': '{' }, /^nx\.json is not valid JSON$/v],
            [
                { 'packages/pub/package.json': [] },
                /^packages\/pub\/package\.json must be an object$/v,
            ],
            [{ 'biome.json': 'null' }, /^biome\.json must be an object$/v],
            [
                { 'pnpm-workspace.yaml': 'packages: [a' },
                /^pnpm-workspace\.yaml is not valid YAML$/v,
            ],
            [
                { 'pnpm-workspace.yaml': 'packages: *unknown' },
                /^pnpm-workspace\.yaml is not valid YAML$/v,
            ],
            [
                { 'pnpm-workspace.yaml': 'packages: 5' },
                /^pnpm-workspace\.yaml: packages must be a list of globs$/v,
            ],
            [
                { 'pnpm-workspace.yaml': null, 'package.json': { workspaces: [1] } },
                /^package\.json: workspaces must be a list of globs$/v,
            ],
            [
                { '.devcontainer/docker-compose.yml': 'services: {' },
                /^\.devcontainer\/docker-compose\.yml is not valid YAML$/v,
            ],
        ];
        for (const [files, problem] of unusable) {
            await expect(auditRepo(files)).to.be.rejectedWith(AuditError, problem);
        }
    });

    test('Rejects a root that is no directory', async () => {
        const root = await tracked({});
        for (const cwd of [Path.join(root, 'missing'), Path.join(root, 'package.json')]) {
            await expect(audit({ cwd, packument, now })).to.be.rejectedWith(
                AuditError,
                `No package.json in ${cwd}`
            );
        }
    });

    afterEach(async () => {
        await Promise.all(removes.splice(0).map(async remove => remove()));
    });

    test('Meets every tier', async () => {
        const report = await auditRepo({});

        expect(problemsOf(report)).to.deep.equal({});
        expect(skippedOf(report)).to.deep.equal({});
        expect(report.tier).to.equal(4);
        expect(report.checks.map(({ tier }) => tier)).to.deep.equal(
            report.checks.map(({ tier }) => tier).toSorted((a, b) => a - b)
        );
    });

    test('Titles each check, with its fix', async () => {
        const report = await auditRepo({});

        for (const { title, fix } of report.checks) {
            expect(title).to.not.equal('');
            expect(fix).to.not.equal('');
        }
        const titles = new Set(report.checks.map(({ title }) => title));
        expect(titles.size).to.equal(report.checks.length);
    });

    test('Meets no tier in a repository with nothing', async () => {
        const report = await auditRepo(
            {
                'package.json': { name: 'solo', engines: { node: '>=24' } },
                'tsconfig.json': { extends: './base.json' },
                'CLAUDE.md': null,
            },
            {}
        );

        expect(report.tier).to.equal(0);
        expect(problemsOf(report)).to.deep.equal({
            'eslint-config': ['.: no eslint.config.js'],
            'check-package': ['.: nothing runs check-package'],
            tsconfig: [".: tsconfig.json doesn't extend @leyman/configs"],
            biome: ['No biome.json at the root'],
            'nx-plugin': ['nx.json has no @leyman/nx-plugin plugin'],
            lifecycle: ['nx.json has no nx-lifecycle plugin, and no project has a lifecycle.json'],
            inject: ['No pnpm-workspace.yaml: the targets assume pnpm'],
            'project-json': ['.: no targets in project.json'],
            devcontainer: ['No .devcontainer/devcontainer.json'],
            ci: [
                'No Dagger module (dagger-module.toml or dagger.json)',
                'No GitHub Actions workflow',
            ],
            agents: [
                'No AGENTS.md',
                "CLAUDE.md isn't a link to AGENTS.md",
                'No skills in .agents/skills',
                ".claude/skills isn't a link to ../.agents/skills, the only skills Claude Code reads",
            ],
        });
        expect(skippedOf(report)).to.deep.equal({
            versions: 'no framework package is a dependency',
            coverage: 'nothing runs c8',
            'images-pinned': 'no .devcontainer',
        });
    });

    test('Skips the TypeScript checks without a TypeScript package', async () => {
        const report = await auditRepo({
            'packages/pub/tsconfig.json': null,
            'packages/private/tsconfig.json': null,
        });

        expect(problemsOf(report)).to.deep.equal({});
        expect(skippedOf(report)).to.deep.equal({
            'eslint-config': 'no package has a tsconfig.json',
            'check-package': 'no public package has a tsconfig.json',
            tsconfig: 'no package has a tsconfig.json',
        });
        expect(report.tier).to.equal(4);
    });

    test('Skips check-package without a public TypeScript package', async () => {
        const report = await auditRepo({ 'packages/pub/tsconfig.json': null });

        expect(skippedOf(report)).to.deep.equal({
            'check-package': 'no public package has a tsconfig.json',
        });
    });

    test('Reports the tier before the first failing one', async () => {
        const report = await auditRepo({ '.devcontainer/devcontainer.json': null });

        expect(report.tier).to.equal(3);
    });

    test("Finds packages that don't lint with the shared config", async () => {
        const report = await auditRepo({ 'eslint.config.js': 'export default [];\n' });

        expect(problemsOf(report)).to.deep.equal({
            'eslint-config': ["packages/pub: eslint.config.js doesn't use @leyman/eslint-config"],
        });
    });

    test('Leaves out a root that lists the other packages', async () => {
        const report = await auditRepo({
            'pnpm-workspace.yaml': (fullRepo['pnpm-workspace.yaml'] as string).replace(
                'packages:\n',
                'packages:\n  - .\n'
            ),
        });

        expect(problemsOf(report)).to.deep.equal({
            'project-json': ['.: no targets in project.json'],
        });
    });

    test('Finds public packages that run no check-package', async () => {
        const report = await auditRepo({
            'packages/pub/project.json': {},
            'packages/pub/package.json': {
                name: 'pub',
                engines: { node: '>=22' },
                devDependencies: { '@leyman/configs': '^0.1.0' },
                scripts: { test: 'mocha' },
            },
        });

        expect(problemsOf(report)).to.deep.equal({
            'check-package': ['packages/pub: nothing runs check-package'],
            'project-json': ['packages/pub: no targets in project.json'],
        });
    });

    test('Reads the floor only from a plain >= range', async () => {
        const published = (node: string): Files => ({
            'packages/pub/package.json': {
                name: 'pub',
                engines: { node },
                devDependencies: { '@leyman/configs': '^0.1.0' },
            },
            'packages/pub/tsconfig.json': { extends: '@leyman/configs/tsconfig.node-24.json' },
        });

        expect(problemsOf(await auditRepo(published(' >=22.10.1 ')))).to.deep.equal({
            tsconfig: [
                "packages/pub: engines.node is  >=22.10.1 , but tsconfig.json doesn't extend @leyman/configs/tsconfig.node-22.json",
            ],
        });
        expect(problemsOf(await auditRepo(published('^20 || >=22')))).to.deep.equal({});
        expect(problemsOf(await auditRepo(published('>=22 <26')))).to.deep.equal({});
    });

    test('Accepts check-package from a script', async () => {
        const report = await auditRepo({
            'packages/pub/project.json': { targets: { tsc: {} } },
            'packages/pub/package.json': {
                name: 'pub',
                engines: { node: '>=22' },
                devDependencies: { '@leyman/configs': '^0.1.0' },
                scripts: { lint: 'check-package --profile esm-only' },
            },
        });

        expect(problemsOf(report)).to.deep.equal({});
    });

    suite('versions', () => {
        const workspaceYaml = (settings: string): string =>
            `${fullRepo['pnpm-workspace.yaml'] as string}${settings}`;
        const configsProblems = async (
            installed: string,
            settings: string,
            published: (name: string) => Promise<Packument | undefined>
        ): Promise<Record<string, readonly string[]>> =>
            problemsOf(
                await audit({
                    cwd: await tracked({
                        'packages/pub/node_modules/@leyman/configs/package.json': {
                            version: installed,
                        },
                        'pnpm-workspace.yaml': workspaceYaml(settings),
                    }),
                    packument: published,
                    now,
                })
            );
        const weekOld = 'minimumReleaseAge: 10080\n';
        const releases = registry('0.3.0', {
            '0.1.9': 30,
            '0.2.0': 10,
            '0.2.1-next.0': 8,
            '0.3.0': 2,
        });

        test("Finds packages behind npm, past pnpm's default minimumReleaseAge", async () => {
            const report = await auditRepo({
                'packages/pub/node_modules/@leyman/configs/package.json': { version: '0.1.9' },
            });

            expect(problemsOf(report)).to.deep.equal({
                versions: [
                    "@leyman/configs: 0.1.9 installed, 0.2.0 is the newest past the minimumReleaseAge (1440 minutes, pnpm's default)",
                ],
            });
        });

        test('Finds a prerelease of the version npm has', async () => {
            expect(
                await configsProblems('0.2.0-next.1', 'minimumReleaseAge: 0\n', packument)
            ).to.deep.equal({
                versions: ['@leyman/configs: 0.2.0-next.1 installed, 0.2.0 on npm'],
            });
        });

        test('Finds packages behind the newest version past minimumReleaseAge', async () => {
            expect(await configsProblems('0.1.9', weekOld, releases)).to.deep.equal({
                versions: [
                    '@leyman/configs: 0.1.9 installed, 0.2.0 is the newest past the minimumReleaseAge (10080 minutes)',
                ],
            });
        });

        test('Accepts the newest version past minimumReleaseAge', async () => {
            expect(await configsProblems('0.2.0', weekOld, releases)).to.deep.equal({});
        });

        test('Accepts versions newer than minimumReleaseAge allows', async () => {
            expect(await configsProblems('0.3.0-next.0', weekOld, releases)).to.deep.equal({});
        });

        test('Accepts any version while none is old enough', async () => {
            expect(
                await configsProblems(
                    '0.1.0',
                    weekOld,
                    registry('0.2.0', { '0.1.9': 6, '0.2.0': 1 })
                )
            ).to.deep.equal({});
        });

        test('Reads minimumReleaseAge from a string of digits, as pnpm does', async () => {
            expect(
                await configsProblems('0.1.9', "minimumReleaseAge: '10080'\n", releases)
            ).to.deep.equal({
                versions: [
                    '@leyman/configs: 0.1.9 installed, 0.2.0 is the newest past the minimumReleaseAge (10080 minutes)',
                ],
            });
        });

        test("Reads a null minimumReleaseAge as pnpm's default", async () => {
            expect(
                await configsProblems('0.2.0', 'minimumReleaseAge: null\n', releases)
            ).to.deep.equal({
                versions: [
                    "@leyman/configs: 0.2.0 installed, 0.3.0 is the newest past the minimumReleaseAge (1440 minutes, pnpm's default)",
                ],
            });
        });

        const invalid: readonly (readonly [setting: string, problem: string])[] = [
            ['minimumReleaseAge: -1\n', 'minimumReleaseAge is -1'],
            ['minimumReleaseAge: -0\n', 'minimumReleaseAge is -0'],
            ['minimumReleaseAge: 1.5\n', 'minimumReleaseAge is 1.5'],
            ["minimumReleaseAge: 'week'\n", 'minimumReleaseAge is "week"'],
            ['minimumReleaseAge: true\n', 'minimumReleaseAge is true'],
            ["minimumReleaseAge: ' 10'\n", 'minimumReleaseAge is " 10"'],
            ["minimumReleaseAge: '10 '\n", 'minimumReleaseAge is "10 "'],
            ["minimumReleaseAge: ['5']\n", 'minimumReleaseAge is ["5"]'],
        ];
        for (const [setting, problem] of invalid) {
            test(`Reports ${setting.trim()}, which pnpm rejects`, async () => {
                expect(await configsProblems('0.3.0', setting, releases)).to.deep.equal({
                    versions: [
                        `pnpm-workspace.yaml: ${problem}, which pnpm rejects: it takes a whole number of minutes`,
                    ],
                });
            });
        }

        test('Reports a minimumReleaseAgeExclude that is not a list, which pnpm rejects', async () => {
            expect(
                await configsProblems('0.3.0', "minimumReleaseAgeExclude: '@leyman/*'\n", releases)
            ).to.deep.equal({
                versions: [
                    'pnpm-workspace.yaml: minimumReleaseAgeExclude is "@leyman/*", which pnpm rejects: it takes a list of package names',
                ],
            });
        });

        test('Compares with latest when minimumReleaseAge is 0', async () => {
            expect(
                await configsProblems('0.2.0', 'minimumReleaseAge: 0\n', releases)
            ).to.deep.equal({
                versions: ['@leyman/configs: 0.2.0 installed, 0.3.0 on npm'],
            });
        });

        test('Compares with latest when minimumReleaseAgeExclude names the package', async () => {
            expect(
                await configsProblems(
                    '0.2.0',
                    `${weekOld}minimumReleaseAgeExclude:\n  - '@leyman/*'\n`,
                    releases
                )
            ).to.deep.equal({
                versions: [
                    '@leyman/configs: 0.2.0 installed, 0.3.0 on npm, which minimumReleaseAgeExclude exempts from the minimumReleaseAge (10080 minutes)',
                ],
            });
        });

        test('Installs the versions minimumReleaseAgeExclude names whatever their age', async () => {
            expect(
                await configsProblems(
                    '0.2.0',
                    `${weekOld}minimumReleaseAgeExclude:\n  - '@leyman/configs@0.3.0'\n`,
                    releases
                )
            ).to.deep.equal({
                versions: [
                    '@leyman/configs: 0.2.0 installed, 0.3.0 on npm, which minimumReleaseAgeExclude exempts from the minimumReleaseAge (10080 minutes)',
                ],
            });
        });

        test('Compares with latest when npm has no publish times', async () => {
            expect(
                await configsProblems('0.2.0', weekOld, async () => ({
                    'dist-tags': { latest: '0.3.0' },
                    versions: { '0.2.0': {}, '0.3.0': {} },
                }))
            ).to.deep.equal({
                versions: [
                    '@leyman/configs: 0.2.0 installed, 0.3.0 on npm, which has no publish times for the minimumReleaseAge (10080 minutes) to check',
                ],
            });
        });

        test('Accepts any version of a package whose every version was unpublished', async () => {
            expect(await configsProblems('0.2.0', weekOld, async () => ({}))).to.deep.equal({});
        });

        test('Accepts versions ahead of npm, and packages npm lacks', async () => {
            const report = await auditRepo({
                'node_modules/@leyman/configs/package.json': { version: '0.2.1-next.1' },
                'node_modules/nx-lifecycle/package.json': { version: '0.0.1' },
                'packages/pub/node_modules/@leyman/configs/package.json': { version: '0.10.0' },
            });

            expect(problemsOf(report)).to.deep.equal({});
        });

        const skipped = async (
            fetchPackument: false | (() => Promise<Packument>)
        ): Promise<CheckResult | undefined> => {
            const report = await audit({ cwd: await tracked({}), packument: fetchPackument, now });
            expect(report.tier).to.equal(4);
            return report.checks.find(({ id }) => id === 'versions');
        };

        test('Skips when nothing is installed yet', async () => {
            const report = await auditRepo({
                'node_modules/@leyman/configs/package.json': null,
                'packages/pub/node_modules/@leyman/configs/package.json': null,
            });

            expect(skippedOf(report)).to.deep.equal({
                versions: 'nothing is installed: install the dependencies first',
            });
            expect(report.tier).to.equal(4);
        });

        test('Skips offline', async () => {
            expect(await skipped(false)).to.include({ skipped: 'offline' });
        });

        test('Skips when the registry fails', async () => {
            const check = await skipped(async () => {
                throw new Error('Down');
            });
            expect(check).to.include({ skipped: "npm's registry: Down" });
        });
    });

    test('Finds configs that miss the shared ones', async () => {
        const report = await auditRepo({
            'packages/pub/tsconfig.json': { extends: ['@leyman/configs/tsconfig.node-24.json'] },
            'packages/private/package.json': { name: 'private', private: true },
            'biome.json': null,
            'biome.jsonc': '{ "extends": ["./other.json"] }',
            'nx.json': {
                plugins: [
                    '@leyman/other',
                    { plugin: '@leyman/nx-plugin', options: { coverage: { branches: 90 } } },
                    { plugin: 'nx-lifecycle/plugin' },
                ],
            },
            'packages/private/.c8rc.json': { 'check-coverage': false, lines: '80' },
            'packages/data/package.json': {
                name: 'data',
                private: true,
                c8: { checkCoverage: false },
            },
            'packages/data/.c8rc': '[]',
        });

        expect(problemsOf(report)).to.deep.equal({
            tsconfig: [
                "packages/private: @leyman/configs isn't installed",
                "packages/pub: engines.node is >=22, but tsconfig.json doesn't extend @leyman/configs/tsconfig.node-22.json",
            ],
            biome: ["biome.json doesn't extend @leyman/configs/biome.base.json"],
            coverage: [
                'nx.json @leyman/nx-plugin coverage: branches at 90%',
                'packages/data/package.json c8: turns check-coverage off',
                'packages/private/.c8rc.json: turns check-coverage off',
            ],
        });
    });

    test('Reads extends lists, and coverage from the options of @leyman/nx-plugin alone', async () => {
        const report = await auditRepo({
            'biome.json': { extends: [42, './local.json', '@leyman/configs/biome.base.json'] },
            'nx.json': {
                plugins: [
                    { plugin: '@leyman/nx-plugin' },
                    { plugin: '@leyman/other', options: { coverage: { lines: 50 } } },
                    'nx-lifecycle/plugin',
                ],
            },
            'packages/private/.c8rc.json': 'null',
        });

        expect(problemsOf(report)).to.deep.equal({});
    });

    test('Finds lowered thresholds wherever c8 reads them', async () => {
        const report = await auditRepo({
            'package.json': {
                name: 'workspace',
                private: true,
                devDependencies: { '@leyman/check-package': '^0.1.0' },
                c8: { functions: 95 },
            },
            '.c8rc': { lines: 90 },
            '.nycrc.json': { 'check-coverage': false },
            'packages/.nycrc': { statements: 99 },
            'packages/data/.c8rc': { lines: 1 },
            'packages/pub/.c8rc.json': { branches: 80 },
            'test/data/.c8rc': { lines: 0 },
        });

        expect(problemsOf(report)).to.deep.equal({
            coverage: [
                'package.json c8: functions at 95%',
                '.c8rc: lines at 90%',
                '.nycrc.json: turns check-coverage off',
                'packages/.nycrc: statements at 99%',
                'packages/data/.c8rc: lines at 1%',
                'packages/pub/.c8rc.json: branches at 80%',
            ],
        });
    });

    test('Holds coverage to 100% whatever runs c8', async () => {
        const pub = (scripts: Readonly<Record<string, string>>): Files => ({
            'nx.json': null,
            'packages/private/.c8rc.json': null,
            'packages/pub/package.json': {
                name: 'pub',
                engines: { node: '>=22' },
                devDependencies: { '@leyman/configs': '^0.1.0' },
                scripts,
            },
        });
        const plugin = await auditRepo({
            ...pub({}),
            'packages/data/project.json': {
                targets: { targets: { executor: '@leyman/nx-plugin:targets' } },
            },
        });
        const script = await auditRepo(
            pub({ test: 'c8 -c node_modules/@leyman/configs/c8rc.json mocha' })
        );
        const lastInScript = await auditRepo(pub({ test: 'pnpm exec c8' }));
        const key = await auditRepo({
            ...pub({}),
            'packages/pub/package.json': fullRepo['packages/pub/package.json'],
        });
        const file = await auditRepo({ ...pub({}), 'packages/private/.c8rc.json': {} });
        const neither = await auditRepo(pub({ test: 'mocha', lint: 'check-package' }));

        expect(skippedOf(plugin).coverage).to.equal(undefined);
        expect(skippedOf(script).coverage).to.equal(undefined);
        expect(skippedOf(lastInScript).coverage).to.equal(undefined);
        expect(skippedOf(key).coverage).to.equal(undefined);
        expect(skippedOf(file).coverage).to.equal(undefined);
        expect(skippedOf(neither).coverage).to.equal('nothing runs c8');
    });

    test("Skips the floor of a package that doesn't name one", async () => {
        const report = await auditRepo({
            'packages/pub/package.json': {
                name: 'pub',
                engines: { node: '^22 || ^24' },
                devDependencies: { '@leyman/configs': '^0.1.0' },
            },
        });

        expect(problemsOf(report)).to.deep.equal({});
    });

    test('Accepts the executors of the plugin and lifecycle', async () => {
        const report = await auditRepo({
            'nx.json': {},
            'packages/data/project.json': {
                targets: { targets: { executor: '@leyman/nx-plugin:targets' }, run: {} },
            },
            'packages/data/lifecycle.json': {},
        });

        expect(problemsOf(report)).to.deep.equal({});
    });

    test('Finds lifecycle.json and a Dagger module at the root, but not in node_modules', async () => {
        const nxJson = { plugins: ['@leyman/nx-plugin'] };
        const root = await auditRepo({
            'nx.json': nxJson,
            'lifecycle.json': {},
            'dagger/dagger-module.toml': null,
            'dagger.json': {},
        });
        const installed = await auditRepo({
            'nx.json': nxJson,
            'node_modules/nx-lifecycle/lifecycle.json': {},
        });

        expect(problemsOf(root)).to.deep.equal({});
        expect(problemsOf(installed)).to.deep.equal({
            lifecycle: ['nx.json has no nx-lifecycle plugin, and no project has a lifecycle.json'],
        });
    });

    test('Finds gaps in the Nx setup', async () => {
        const report = await auditRepo({
            'nx.json': null,
            'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
            'packages/ignored/package.json': null,
            'packages/data/project.json': { targets: {} },
            'packages/private/project.json': null,
        });

        expect(problemsOf(report)).to.deep.equal({
            'nx-plugin': ['nx.json has no @leyman/nx-plugin plugin'],
            lifecycle: ['nx.json has no nx-lifecycle plugin, and no project has a lifecycle.json'],
            inject: ["injectWorkspacePackages isn't true", "dedupeInjectedDeps isn't false"],
            'project-json': [
                'packages/data: no targets in project.json',
                'packages/private: no targets in project.json',
            ],
        });
    });

    test('Finds images without a digest', async () => {
        const report = await auditRepo({
            '.devcontainer/Dockerfile': `ARG VERSION="24"\nFROM node:\${VERSION}\nFROM $OTHER\n`,
            '.devcontainer/empty-compose.yml': '',
            '.devcontainer/build.compose.yaml': 'services:\n  a: null\n  b:\n    build: .\n',
            '.devcontainer/docker-compose.yml': `services:\n  a:\n    image: valkey:9\n  b:\n    image: \${IMAGE:-postgres:18}\n`,
        });

        expect(problemsOf(report)).to.deep.equal({
            'images-pinned': [
                '.devcontainer/Dockerfile: node:24',
                '.devcontainer/Dockerfile: $OTHER',
                '.devcontainer/docker-compose.yml: valkey:9',
                '.devcontainer/docker-compose.yml: postgres:18',
            ],
        });
    });

    test('Reads a Dockerfile as Docker does', async () => {
        const report = await auditRepo({
            '.devcontainer/Dockerfile': `ARG TAG=1
#arg TAG=2
ARG  QUOTED='a'b'
FROM  --platform=linux/amd64  node:$TAG  AS  build
#from evil:1
FROM build
FROM base:\${QUOTED}
`,
            '.devcontainer/docker-compose.yml': `services:\n  a:\n    image: \${REGISTRY-docker.io}/valkey:9\n`,
        });

        expect(problemsOf(report)).to.deep.equal({
            'images-pinned': [
                '.devcontainer/Dockerfile: node:1',
                ".devcontainer/Dockerfile: base:a'b",
                '.devcontainer/docker-compose.yml: docker.io/valkey:9',
            ],
        });
    });

    test("Finds the devcontainer.json's own image without a digest", async () => {
        const report = await auditRepo({
            '.devcontainer/devcontainer.json': { image: 'mcr.microsoft.com/devcontainers/base' },
            '.devcontainer/other/devcontainer.json': '{ // A build, not an image\n}',
        });

        expect(problemsOf(report)).to.deep.equal({
            'images-pinned': [
                '.devcontainer/devcontainer.json: mcr.microsoft.com/devcontainers/base',
            ],
        });
    });

    test('Skips the images of a devcontainer that names none', async () => {
        const report = await auditRepo({
            '.devcontainer/Dockerfile': 'FROM scratch\n',
            '.devcontainer/docker-compose.yml': null,
        });

        const hidden = await auditRepo({
            '.devcontainer/devcontainer.json': null,
            '.devcontainer/Dockerfile': null,
            '.devcontainer/docker-compose.yml': null,
            '.devcontainer/.env': '',
        });

        expect(skippedOf(report)).to.deep.equal({
            'images-pinned': 'no image in .devcontainer',
        });
        expect(skippedOf(hidden)['images-pinned']).to.equal('no image in .devcontainer');
    });

    test('Finds workarounds without a note', async () => {
        const report = await auditRepo({
            'package.json': {
                name: 'workspace',
                private: true,
                pnpm: {
                    overrides: {},
                    patchedDependencies: {},
                    packageExtensions: {},
                    peerDependencyRules: {},
                },
            },
            'packages/ignored/package.json': null,
            'pnpm-workspace.yaml': `packages:
  - packages/*
injectWorkspacePackages: true
dedupeInjectedDeps: false
overrides:
  a: '1'
  # Until b 2
  b: '1'
  c: '1'

  d: '1'
packageExtensions: []
peerDependencyRules:
  # The rules of this section
  allowedVersions:
    e: '1'
  ignoreMissing:
    f: '1'
`,
        });

        expect(problemsOf(report)).to.deep.equal({
            workarounds: [
                "package.json pnpm.overrides: can't hold a note, move it to pnpm-workspace.yaml",
                "package.json pnpm.patchedDependencies: can't hold a note, move it to pnpm-workspace.yaml",
                "package.json pnpm.packageExtensions: can't hold a note, move it to pnpm-workspace.yaml",
                "package.json pnpm.peerDependencyRules: can't hold a note, move it to pnpm-workspace.yaml",
                'overrides: a',
                'overrides: d',
                'peerDependencyRules.ignoreMissing: f',
            ],
        });
    });

    test("Accepts the root's skills and links", async () => {
        const report = await auditRepo({ 'CLAUDE.md': '# Not a link\n' });

        expect(problemsOf(report)).to.deep.equal({
            agents: ["CLAUDE.md isn't a link to AGENTS.md"],
        });
    });

    test('Reads package.json workspaces', async () => {
        const base = await auditRepo({
            'pnpm-workspace.yaml': null,
            'package.json': { name: 'workspace', private: true, workspaces: ['packages/pub'] },
        });
        const packagesKey = await auditRepo({
            'pnpm-workspace.yaml': null,
            'package.json': {
                name: 'workspace',
                private: true,
                workspaces: { packages: ['packages/private'] },
            },
        });
        const empty = await auditRepo({ 'pnpm-workspace.yaml': '' });
        const neither = await auditRepo({
            'pnpm-workspace.yaml': 'injectWorkspacePackages: true\n',
            'package.json': { name: 'workspace', private: true },
        });

        expect(problemsOf(base)['project-json']).to.equal(undefined);
        expect(problemsOf(packagesKey)['check-package']).to.equal(undefined);
        expect(problemsOf(empty).inject).to.have.length(2);
        expect(problemsOf(neither)['project-json']).to.deep.equal([
            '.: no targets in project.json',
        ]);
    });

    test('Defaults to the working directory and npm', async () => {
        const root = await tracked({
            'node_modules/@leyman/configs/package.json': null,
            'packages/pub/node_modules/@leyman/configs/package.json': null,
        });
        const cwd = process.cwd();
        process.chdir(root);
        try {
            const report = await audit();
            expect(report).to.include({ root, tier: 4 });
        } finally {
            process.chdir(cwd);
        }
    });

    test('Rejects without a package.json', async () => {
        const root = await tracked({}, {});

        await expect(audit({ cwd: root })).to.eventually.be.rejectedWith(
            /^No package\.json in .*: run the audit from a repository's root$/v
        );
    });

    test('Fails on a file it cannot read', async () => {
        const root = await tracked({ 'biome.json': null });
        await mkdir(Path.join(root, 'biome.json'));

        await expect(audit({ cwd: root, packument: false })).to.eventually.be.rejectedWith(
            /EISDIR/v
        );
    });
});
