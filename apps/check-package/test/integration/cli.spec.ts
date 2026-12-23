import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { createWorkspace, goodPackage, npmStandIn, tsc } from './lib/fixtures.js';

const execFileAsync = promisify(execFile);

suite('cli', () => {
    test('--help', async () => {
        const result = await execFileAsync('./bin.mjs', ['--help']);

        expect(result.stdout).to.contain('Check a package exactly as it would be published');
    });

    test('--version', async () => {
        const result = await execFileAsync('./bin.mjs', ['--version']);

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
    });

    suite('Checks a package', () => {
        const withWorkspace = beforeEach(createWorkspace);
        withWorkspace.afterEach(async ({ tmpDir }) => {
            await tmpDir.cleanup();
        });

        withWorkspace.test(
            'Prints that it found no problems',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/data/a.json': '{}',
                    'pkg/tsconfig.json': JSON.stringify({ extends: '../configs/node-22.json' }),
                });

                const result = await execFileAsync('./bin.mjs', [
                    '--cwd',
                    cwd,
                    '--root',
                    resolve('.'),
                    '--pack-with',
                    'pnpm',
                    '--profile',
                    'esm-only',
                    '--not-published',
                    'data',
                    '--floor-tsconfig',
                    './configs/node-{major}.json',
                    '--tsc',
                    tsc,
                ]);

                expect(result.stdout).to.equal(
                    'pkg: publint, attw, the floor, the peer ranges, the published files, the README, the imports and tsc found no problems\n'
                );
                expect(result.stderr).to.equal('');
            }
        );

        withWorkspace.test(
            'Prints that a package without entry points was checked as files only',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    'pkg/package.json': JSON.stringify({
                        name: 'configs-package',
                        version: '1.0.0',
                        type: 'module',
                        license: 'MIT',
                        files: ['tsconfig.base.json'],
                    }),
                    'pkg/tsconfig.base.json': '{}',
                });

                const result = await execFileAsync('./bin.mjs', ['--cwd', cwd]);

                expect(result.stdout).to.equal(
                    'pkg: has no entry point, and publint, the floor, the peer ranges, the published files and the README found no problems\n'
                );
            }
        );

        withWorkspace.test(
            'Packs with npm for an npm lockfile',
            async ({ cwd, resolve, writeFiles, writeScript }) => {
                await writeFiles({ ...goodPackage(), 'package-lock.json': '{}' });
                await rm(resolve('pnpm-lock.yaml'));
                await writeScript('bin/npm', npmStandIn);

                const result = await execFileAsync(
                    './bin.mjs',
                    ['--cwd', cwd, '--profile', 'esm-only', '--tsc', tsc],
                    // eslint-disable-next-line n/no-process-env -- The CLI finds npm on PATH, so the stand-in goes first
                    { env: { ...process.env, PATH: `${resolve('bin')}:${process.env.PATH ?? ''}` } }
                );

                expect(result.stdout).to.include('found no problems');
            }
        );

        withWorkspace.test(
            "Ignores pnpm's allowed peer versions when packing with npm",
            async ({ cwd, resolve, writeFiles, writeScript }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { plugin: '^1' },
                        peerDependencies: { host: '^1 || ^2' },
                    }),
                    'package-lock.json': '{}',
                    'pnpm-workspace.yaml':
                        "packages:\n  - pkg\npeerDependencyRules:\n  allowedVersions:\n    plugin>host: '2'\n",
                    'node_modules/plugin/package.json': JSON.stringify({
                        peerDependencies: { host: '^1' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });
                await rm(resolve('pnpm-lock.yaml'));
                await writeScript('bin/npm', npmStandIn);

                // eslint-disable-next-line n/no-process-env -- The CLI finds npm on PATH, so the stand-in goes first
                const env = { ...process.env, PATH: `${resolve('bin')}:${process.env.PATH ?? ''}` };

                const thrown: unknown = await expect(
                    execFileAsync(
                        './bin.mjs',
                        ['--cwd', cwd, '--profile', 'esm-only', '--tsc', tsc],
                        {
                            env,
                        }
                    )
                ).to.be.rejectedWith(Error);

                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes(
                        `peerDependencies: host is "^1 || ^2", which allows versions outside plugin's "^1". Narrow it to fit.`
                    );
            }
        );

        withWorkspace.test('Prints problems and fails', async ({ cwd, writeFiles }) => {
            await writeFiles({ ...goodPackage(), 'pkg/data/a.json': '{}' });

            const thrown: unknown = await expect(
                execFileAsync('./bin.mjs', ['--cwd', cwd, '--profile', 'esm-only', '--tsc', tsc])
            ).to.be.rejectedWith(Error);

            expect(thrown).to.have.property('code', 1);
            expect(thrown)
                .to.have.property('stderr')
                .that.includes('files: "data" is not published');
        });

        suite('--accept', () => {
            const problem =
                'files: "src" is published, but should never be. Remove it from "files" in package.json.';
            const withPublishedSource = withWorkspace.beforeEach(async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({ files: ['dist', 'src'] }),
                    'pkg/src/index.ts': '',
                });
                return { args: ['--cwd', cwd, '--profile', 'esm-only', '--tsc', tsc] };
            });

            withPublishedSource.test(
                'Prints each accepted problem with its reason, and passes',
                async ({ args, resolve, writeFiles }) => {
                    await writeFiles({
                        'pkg/accepted.json': JSON.stringify([
                            { problem, reason: 'Source maps point to it' },
                        ]),
                    });

                    const { stdout } = await execFileAsync('./bin.mjs', [
                        ...args,
                        '--accept',
                        resolve('pkg/accepted.json'),
                    ]);

                    expect(stdout).to.include(`accepted (Source maps point to it): ${problem}\n`);
                }
            );

            const malformed = {
                'no reason': JSON.stringify([{ problem }]),
                'a blank reason': JSON.stringify([{ problem, reason: ' ' }]),
                'no list': JSON.stringify({ problem, reason: 'Known' }),
                'a list of text': JSON.stringify([problem]),
                'a list of nothing': '[null]',
            };
            for (const [name, content] of Object.entries(malformed)) {
                withPublishedSource.test(
                    `Fails for a file with ${name}`,
                    async ({ args, resolve, writeFiles }) => {
                        await writeFiles({ 'accepted.json': content });

                        const thrown: unknown = await expect(
                            execFileAsync('./bin.mjs', [
                                ...args,
                                '--accept',
                                resolve('accepted.json'),
                            ])
                        ).to.be.rejectedWith(Error);

                        expect(thrown).to.have.property(
                            'stderr',
                            `${resolve('accepted.json')} must be an array of { "problem": "<exactly as reported>", "reason": "<why>" }\n`
                        );
                    }
                );
            }

            withPublishedSource.test(
                'Fails for a file it cannot read',
                async ({ args, resolve }) => {
                    const thrown: unknown = await expect(
                        execFileAsync('./bin.mjs', [...args, '--accept', resolve('missing.json')])
                    ).to.be.rejectedWith(Error);

                    expect(thrown)
                        .to.have.property('stderr')
                        .that.includes(`Can't read ${resolve('missing.json')}: ENOENT`);
                }
            );
        });

        withWorkspace.test('Prints suggestions', async ({ cwd, writeFiles }) => {
            await writeFiles(
                goodPackage({ exports: { '.': './dist/missing.js' }, type: undefined })
            );

            const thrown: unknown = await expect(
                execFileAsync('./bin.mjs', ['--cwd', cwd, '--profile', 'esm-only', '--tsc', tsc])
            ).to.be.rejectedWith(Error);

            expect(thrown)
                .to.have.property('stdout')
                .that.match(/publint suggestion \w+:/v);
        });

        withWorkspace.test(
            'Fails when the check itself cannot run',
            async ({ cwd, writeFiles }) => {
                await writeFiles(goodPackage());

                const thrown: unknown = await expect(
                    execFileAsync('./bin.mjs', ['--cwd', cwd, '--profile', 'esm-only'])
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('code', 1);
                expect(thrown).to.have.property('stderr').that.includes('no tsc is installed');
            }
        );

        withWorkspace.test(
            'Prints why the check cannot run without a stack trace',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());
                await rm(resolve('pnpm-lock.yaml'));

                const thrown: unknown = await expect(
                    execFileAsync('./bin.mjs', ['--cwd', cwd, '--tsc', tsc])
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('code', 1);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.matches(/^No lockfile found[^\n]*\n$/v);
            }
        );

        withWorkspace.test(
            'Prints that the package manager is not installed',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'empty/.keep': '' });

                const thrown: unknown = await expect(
                    execFileAsync(
                        process.execPath,
                        ['./bin.mjs', '--cwd', cwd, '--pack-with', 'npm', '--tsc', tsc],
                        // eslint-disable-next-line n/no-process-env -- The environment, with a PATH that has no npm
                        { env: { ...process.env, PATH: resolve('empty') } }
                    )
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('stderr', `npm pack failed (ENOENT) in ${cwd}\n`);
            }
        );

        withWorkspace.test('Prints that the package directory is missing', async ({ resolve }) => {
            const thrown: unknown = await expect(
                execFileAsync('./bin.mjs', ['--cwd', resolve('missing')])
            ).to.be.rejectedWith(Error);

            expect(thrown).to.have.property('code', 1);
            expect(thrown).to.have.property(
                'stderr',
                `Directory not found: ${resolve('missing')}\n`
            );
        });

        withWorkspace.test(
            "Leaves an error that isn't the check's uncaught",
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());
                await rm(resolve('pkg/package.json'));
                await mkdir(resolve('pkg/package.json'));

                const thrown: unknown = await expect(
                    execFileAsync('./bin.mjs', ['--cwd', cwd])
                ).to.be.rejectedWith(Error);

                // Node.js's dump of an uncaught error (a file system error has no stack frames), not a message
                expect(thrown).to.have.property('code', 1);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('triggerUncaughtException')
                    .and.includes('EISDIR: illegal operation on a directory');
            }
        );
    });

    test('Rejects unknown options', async () => {
        const thrown: unknown = await expect(
            execFileAsync('./bin.mjs', ['--unknown'])
        ).to.be.rejectedWith(Error);

        expect(thrown).to.have.property('stderr').that.includes('Unknown argument');
    });
});
