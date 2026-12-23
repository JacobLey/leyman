import { realpath, rm } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { TrustedTscError } from '#internal/lib/error.js';
import { planTsc } from '#internal/lib/plan.js';
import { createFixture } from '#test/lib/fixture.js';

const mapper = (exec: unknown = ['node', 'bin.mjs']): object => ({
    name: 'mapper',
    version: '1.2.3',
    typescript: { contentMapper: { exec } },
});

const withProject = beforeEach(createFixture).beforeEach(async ({ fixture }) => {
    await fixture.write({
        'package.json': { trustedContentMappers: ['mapper'] },
        'tsconfig.json': { contentMappers: [{ package: 'mapper', extensions: ['.x'] }] },
        'node_modules/mapper/package.json': mapper(),
    });
});
withProject.afterEach(async ({ fixture }) => {
    await fixture.tmpDir.cleanup();
});

suite('planTsc', () => {
    withProject.test('runs trusted mappers in the sandbox', async ({ fixture }) => {
        const root = await realpath(fixture.tmpDir.path);

        expect(
            await planTsc(['--noEmit'], fixture.tmpDir.path, {
                HOME: '/home',
                NODE_OPTIONS: '--allow-child-process',
                PATH: '/bin',
                TERM: undefined,
                TOKEN: 'secret',
            })
        ).to.deep.equal({
            configFile: fixture.path('tsconfig.json'),
            args: ['--project', `${root}/tsconfig.json`, '--noEmit', '--runExternalCode'],
            mayInherit: false,
            env: {
                PATH: Path.dirname(process.execPath),
                NODE_OPTIONS: `--permission --no-experimental-sqlite --allow-fs-read="${root}/node_modules/mapper"`,
            },
            mappers: [
                {
                    name: 'mapper',
                    version: '1.2.3',
                    directory: fixture.path('node_modules/mapper'),
                },
            ],
        });
    });

    withProject.test('grants in code-unit order', async ({ fixture }) => {
        const root = await realpath(fixture.tmpDir.path);
        await fixture.write({
            'node_modules/mapper/package.json': {
                ...mapper(),
                dependencies: { a_b: '^1', 'a-b': '^1' },
            },
            'node_modules/a_b/package.json': { name: 'a_b' },
            'node_modules/a-b/package.json': { name: 'a-b' },
        });

        const { env } = await planTsc([], fixture.tmpDir.path, {});

        expect(env.NODE_OPTIONS).to.equal(
            [
                '--permission',
                '--no-experimental-sqlite',
                ...['a-b', 'a_b', 'mapper'].map(
                    name => `--allow-fs-read="${root}/node_modules/${name}"`
                ),
            ].join(' ')
        );
    });

    withProject.test('a mapper without a version', async ({ fixture }) => {
        await fixture.write({
            'node_modules/mapper/package.json': {
                typescript: { contentMapper: { exec: ['node', 'x.js'] } },
            },
        });
        const plan = await planTsc([], fixture.tmpDir.path, {});

        expect(plan.mappers).to.deep.equal([
            { name: 'mapper', version: '', directory: fixture.path('node_modules/mapper') },
        ]);
    });

    withProject.test('keeps the whole environment without mappers', async ({ fixture }) => {
        await fixture.write({ 'tsconfig.json': {} });

        const { env } = await planTsc([], fixture.tmpDir.path, { TOKEN: 'secret' });
        expect(env).to.deep.equal({ TOKEN: 'secret' });
    });

    withProject.test('passes on the arguments without mappers', async ({ fixture }) => {
        await fixture.write({ 'test/tsconfig.json': { extends: '../tsconfig.json' } });

        expect(await planTsc(['-w', '-p', 'test'], fixture.tmpDir.path, {})).to.deep.equal({
            configFile: fixture.path('test/tsconfig.json'),
            args: ['-w', '-p', 'test'],
            env: {},
            mappers: [],
            mayInherit: true,
        });
    });

    withProject.test('refuses to watch with mappers', async ({ fixture }) => {
        await expect(planTsc(['--watch'], fixture.tmpDir.path, {})).to.be.rejectedWith(
            TrustedTscError,
            "--watch isn't supported with content mappers"
        );
    });

    withProject.test('refuses a mapper that is not trusted', async ({ fixture }) => {
        const untrusted = `Content mapper 'mapper' isn't trusted: add it to trustedContentMappers in the package.json of ${fixture.tmpDir.path}.`;
        await fixture.write({ 'package.json': { trustedContentMappers: ['other'] } });
        await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
            TrustedTscError,
            untrusted
        );

        await fixture.write({ 'package.json': {} });
        await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
            TrustedTscError,
            untrusted
        );
    });

    withProject.test('refuses a project without a package.json', async ({ fixture }) => {
        await fixture.write({
            'project/tsconfig.json': { contentMappers: [{ package: 'mapper' }] },
        });
        await rm(fixture.path('package.json'));

        await expect(planTsc(['-p', 'project'], fixture.tmpDir.path, {})).to.be.rejectedWith(
            TrustedTscError,
            "Content mapper 'mapper' isn't trusted"
        );
    });

    withProject.test('refuses a malformed trustedContentMappers', async ({ fixture }) => {
        for (const trustedContentMappers of ['mapper', ['mapper', 1]]) {
            await fixture.write({ 'package.json': { trustedContentMappers } });
            await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
                TrustedTscError,
                `trustedContentMappers in ${fixture.path('package.json')} must be an array of package names.`
            );
        }
    });

    withProject.test('refuses a mapper that is not installed', async ({ fixture }) => {
        await fixture.write({ 'tsconfig.json': { contentMappers: [{ package: 'other' }] } });
        await fixture.write({ 'package.json': { trustedContentMappers: ['other'] } });

        await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
            TrustedTscError,
            "Content mapper 'other' isn't installed."
        );
    });

    withProject.test('refuses a mapper Node does not run', async ({ fixture }) => {
        for (const exec of [null, 'node bin.mjs', ['deno', 'bin.ts']]) {
            await fixture.write({ 'node_modules/mapper/package.json': mapper(exec) });
            await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
                TrustedTscError,
                "Content mapper 'mapper' isn't run by node, so it can't be sandboxed."
            );
        }
    });

    withProject.test('refuses anything but a script right after node', async ({ fixture }) => {
        for (const args of [
            [],
            [1],
            ['--allow-fs-read=*', 'bin.mjs'],
            ['--allow_child_process', 'bin.mjs'],
            ['--config-file=node.config.json', 'bin.mjs'],
            ['--max-old-space-size=100', 'bin.mjs'],
            ['-r./bin.js'],
            ['inspect', 'bin.mjs'],
        ]) {
            await fixture.write({
                'node_modules/mapper/package.json': mapper(['node', ...args]),
            });
            await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
                TrustedTscError,
                'Content mapper \'mapper\' must be run as ["node", "<script>.js"], without options for node, which could replace the sandbox.'
            );
        }
    });

    withProject.test('leaves arguments after the script to the mapper', async ({ fixture }) => {
        await fixture.write({
            'node_modules/mapper/package.json': mapper(['node', './bin.js', '--allow-addons']),
        });

        const { mappers } = await planTsc([], fixture.tmpDir.path, {});
        expect(mappers).to.have.lengthOf(1);
    });

    withProject.test('refuses a name that leads out of node_modules', async ({ fixture }) => {
        await fixture.write({
            'package.json': { trustedContentMappers: ['../mapper'] },
            'tsconfig.json': { contentMappers: [{ package: '../mapper' }] },
        });

        await expect(planTsc([], fixture.tmpDir.path, {})).to.be.rejectedWith(
            TrustedTscError,
            "'../mapper' isn't the name of a package."
        );
    });
});
