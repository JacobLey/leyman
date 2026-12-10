import type { Context } from 'mocha';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { mutationConfig, MutationConfigError, mutationPaths } from '@leyman/mutation';
import { beforeEach, suite, test } from 'mocha-chain';

const tempRoot = '/temp';

suite('mutationPaths', () => {
    test('Puts each package in a directory of its own', () => {
        expect(mutationPaths({ packageName: 'haywire', tempRoot })).to.deep.equal({
            sandboxes: '/temp/leyman-mutation/haywire/sandboxes',
            htmlReport: '/temp/leyman-mutation/haywire/reports/mutation.html',
            jsonReport: '/temp/leyman-mutation/haywire/reports/mutation.json',
        });
    });

    test('Keeps a scoped name in one directory', () => {
        expect(mutationPaths({ packageName: '@leyman/mutation', tempRoot }).sandboxes).to.equal(
            '/temp/leyman-mutation/@leyman+mutation/sandboxes'
        );
    });
});

suite('mutationConfig', () => {
    const withPackage = beforeEach(async function (this: Context) {
        this.timeout(5000);
        const packageRoot = await mkdtemp(Path.join(Os.tmpdir(), 'leyman-mutation-config-'));
        const write = async (file: string, content = ''): Promise<void> => {
            await mkdir(Path.dirname(Path.join(packageRoot, file)), { recursive: true });
            await writeFile(Path.join(packageRoot, file), content);
        };
        await write('package.json', JSON.stringify({ name: 'my-package' }));
        return { packageRoot, write };
    });

    withPackage.afterEach(async ({ packageRoot }) => {
        await rm(packageRoot, { recursive: true, force: true });
    });

    withPackage.test('Runs unit tests', async ({ packageRoot, write }) => {
        await write('test/unit/a.spec.ts');

        const { options, paths } = await mutationConfig({ packageRoot, tempRoot });

        expect(options).to.deep.include({
            mutate: ['src/**/*.{ts,mts,cts}', '!src/**/*.d.{ts,mts,cts}'],
            testRunner: 'mocha',
            coverageAnalysis: 'perTest',
            concurrency: 4,
            mochaOptions: {
                spec: ['dist-test/unit/**/*.spec.*js'],
                'no-config': true,
                'no-package': true,
            },
            symlinkNodeModules: false,
            tsconfigFile: 'tsconfig.mutation-none.json',
            disableTypeChecks: false,
            tempDirName: '/temp/leyman-mutation/my-package/sandboxes',
            ignorePatterns: ['/dist', '/dist-test'],
            htmlReporter: { fileName: '/temp/leyman-mutation/my-package/reports/mutation.html' },
            jsonReporter: { fileName: '/temp/leyman-mutation/my-package/reports/mutation.json' },
        });
        expect(paths).to.deep.equal(mutationPaths({ packageName: 'my-package', tempRoot }));
    });

    withPackage.test('Runs as many test runners as asked', async ({ packageRoot, write }) => {
        await write('test/unit/a.spec.ts');

        const { options } = await mutationConfig({ packageRoot, tempRoot, concurrency: 2 });

        expect(options.concurrency).to.equal(2);
    });

    withPackage.test('Builds with the package node_modules', async ({ packageRoot, write }) => {
        await write('test/unit/a.spec.ts');

        const { options } = await mutationConfig({ packageRoot, tempRoot });

        expect(options.buildCommand).to.match(
            /^bash \S+\/scripts\/build-sandbox\.sh \S+ \S+\/swc-compile\.sh$/v
        );
        expect(options.buildCommand).to.contain(` ${Path.join(packageRoot, 'node_modules')} `);
    });

    withPackage.test(
        'Gives the sandbox the Biome config from a directory above',
        async ({ packageRoot, write }) => {
            await write('biome.json', '{}');
            await write('nested/biome.jsonc', '{}');
            await write('nested/package/package.json', JSON.stringify({ name: 'nested' }));
            await write('nested/package/test/unit/a.spec.ts');

            const { options } = await mutationConfig({
                packageRoot: Path.join(packageRoot, 'nested/package'),
                tempRoot,
            });

            expect(options.buildCommand).to.match(
                new RegExp(
                    String.raw`^bash \S+/scripts/build-sandbox\.sh \S+ \S+/swc-compile\.sh ${RegExp.escape(Path.join(packageRoot, 'nested/biome.jsonc'))}$`,
                    'v'
                )
            );
        }
    );

    withPackage.test(
        'Prefers biome.json to biome.jsonc in one directory',
        async ({ packageRoot, write }) => {
            await write('biome.json', '{}');
            await write('biome.jsonc', '{}');
            await write('package/package.json', JSON.stringify({ name: 'nested' }));
            await write('package/test/unit/a.spec.ts');

            const { options } = await mutationConfig({
                packageRoot: Path.join(packageRoot, 'package'),
                tempRoot,
            });

            expect(options.buildCommand).to.match(
                new RegExp(` ${RegExp.escape(Path.join(packageRoot, 'biome.json'))}$`, 'v')
            );
        }
    );

    withPackage.test(
        'Leaves a Biome config of the package to its copy',
        async ({ packageRoot, write }) => {
            await write('biome.jsonc', '{}');
            await write('test/unit/a.spec.ts');

            const { options } = await mutationConfig({ packageRoot, tempRoot });

            expect(options.buildCommand).to.match(/\/swc-compile\.sh$/v);
        }
    );

    withPackage.test('Loads the mocha runner by URL', async ({ packageRoot, write }) => {
        await write('test/unit/a.spec.ts');

        const { options } = await mutationConfig({ packageRoot, tempRoot });

        expect(options.plugins).to.deep.equal([
            import.meta.resolve('@stryker-mutator/mocha-runner'),
        ]);
    });

    withPackage.test('Runs integration tests', async ({ packageRoot, write }) => {
        await write('test/integration/a.spec.ts');

        const { options } = await mutationConfig({ packageRoot, tempRoot });

        expect(options)
            .to.have.nested.property('mochaOptions.spec')
            .that.deep.equals(['dist-test/integration/**/*.spec.*js']);
    });

    withPackage.test('Runs both suites', async ({ packageRoot, write }) => {
        await write('test/unit/a.spec.ts');
        await write('test/integration/a.spec.ts');

        const { options } = await mutationConfig({ packageRoot, tempRoot });

        expect(options)
            .to.have.nested.property('mochaOptions.spec')
            .that.deep.equals([
                'dist-test/unit/**/*.spec.*js',
                'dist-test/integration/**/*.spec.*js',
            ]);
    });

    withPackage.test('Mutates only the files given', async ({ packageRoot, write }) => {
        await write('test/unit/a.spec.ts');

        const { options } = await mutationConfig({
            packageRoot,
            tempRoot,
            mutate: ['src/a.ts:1-3'],
        });

        expect(options.mutate).to.deep.equal(['src/a.ts:1-3']);
    });

    withPackage.test('Fails without tests', async ({ packageRoot }) => {
        const thrown: unknown = await expect(
            mutationConfig({ packageRoot, tempRoot })
        ).to.be.rejectedWith(MutationConfigError);

        expect(thrown).to.have.property('name', 'MutationConfigError');
        expect(thrown).to.have.property(
            'message',
            'my-package has no tests to run: neither test/unit/ nor test/integration/ exists'
        );
    });

    withPackage.test('Fails without a name', async ({ packageRoot, write }) => {
        await write('package.json', '{}');

        await expect(mutationConfig({ packageRoot, tempRoot })).to.be.rejectedWith(
            MutationConfigError,
            `${Path.join(packageRoot, 'package.json')} has no name`
        );
    });

    withPackage.test('Fails without a package.json', async ({ packageRoot }) => {
        await rm(Path.join(packageRoot, 'package.json'));

        const thrown: unknown = await expect(
            mutationConfig({ packageRoot, tempRoot })
        ).to.be.rejectedWith(MutationConfigError, `No package.json in ${packageRoot}`);

        expect(thrown).to.have.nested.property('cause.code', 'ENOENT');
    });

    withPackage.test('Takes only a directory as a suite', async ({ packageRoot, write }) => {
        await write('test/unit');

        await expect(mutationConfig({ packageRoot, tempRoot })).to.be.rejectedWith(
            MutationConfigError,
            'my-package has no tests to run'
        );
    });
});
