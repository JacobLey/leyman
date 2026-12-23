import type { TmpDirContext } from './lib/fixtures.js';
import { exec } from 'node:child_process';
import { access, readdir, rm, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { verify } from 'generated-signature';
import { beforeEach, suite, test } from 'mocha-chain';
import { createTmpDir, userSchema } from './lib/fixtures.js';
import { startSchemaServer } from './lib/server.js';

const execAsync = promisify(exec);

// What the command needs to run, and to record its coverage
/* eslint-disable n/no-process-env -- Only these are passed on, so the tests are the same in CI and outside of it */
const withoutCi = {
    NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
    PATH: process.env.PATH,
};
/* eslint-enable n/no-process-env */
const inCi = { ...withoutCi, CI: 'true' };

/**
 * Runs a command that must fail.
 *
 * @param command - shell command, expected to exit with an error
 * @param [env] - environment to run it in, by default this process's
 * @returns its exit code and output
 */
const execFailure = async (
    command: string,
    env?: Readonly<Record<string, string | undefined>>
): Promise<{ code: number; stderr: string; stdout: string }> => {
    const thrown: unknown = await expect(execAsync(command, { env })).to.be.rejectedWith(Error);
    const { code, stderr, stdout } = thrown as { code: number; stderr: string; stdout: string };
    return { code, stderr, stdout };
};

suite('cli', () => {
    test('--help', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain(
            'Check the TypeScript types generated from a JSON Schema file'
        );
        expect(result.stderr).to.equal('');
    });

    test('--version', async () => {
        const result = await execAsync('./bin.mjs --version');

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
        expect(result.stderr).to.equal('');
    });

    test('input is required', async () => {
        const thrown: unknown = await expect(execAsync('./bin.mjs --write')).to.be.rejectedWith(
            Error
        );
        expect(thrown).to.have.property('stderr').that.includes('Not enough non-option arguments');
    });

    suite('writes files', () => {
        const withTmpDir = beforeEach(createTmpDir);
        withTmpDir.afterEach(async ctx => {
            await ctx.tmpDir.cleanup();
        });

        withTmpDir.test('writes types next to the schema, and logs the file', async ctx => {
            await ctx.writeJson('user.json', userSchema);

            const result = await execAsync(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`);

            expect(result.stdout).to.equal(`${ctx.resolve('user.ts')}\n`);
            expect(result.stderr).to.equal('');
            expect(await ctx.read('user.ts')).to.contain('export type Schema');
        });

        withTmpDir.test('--output and --name', async ctx => {
            await ctx.writeJson('user.json', userSchema);

            await execAsync(
                `./bin.mjs user.json -o types/user-types.ts --name User --write --cwd ${ctx.tmpDir.path}`
            );

            expect(await ctx.read('types/user-types.ts')).to.contain('export type User');
        });

        withTmpDir.test('--signed and --force', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await writeFile(ctx.resolve('user.ts'), 'handwritten\n');

            await execAsync(
                `./bin.mjs user.json --signed --force --write --cwd ${ctx.tmpDir.path}`
            );

            expect(verify(await ctx.read('user.ts'))).to.deep.equal({ status: 'valid' });
        });

        withTmpDir.test('does not overwrite a file it did not write, unless --force', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await writeFile(ctx.resolve('user.ts'), 'handwritten\n');
            const command = `./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`;

            expect(await execFailure(command)).to.deep.equal({
                code: 1,
                stderr: [
                    'The output file may hold edits, so it was not overwritten. Pass --force to overwrite it, or --output to write another',
                    `Caused by: PopulateFilesOwnershipError: File ${ctx.resolve('user.ts')} exists but is not marked as generated. Pass \`force\` to overwrite it.`,
                    '',
                ].join('\n'),
                stdout: '',
            });
            expect(await ctx.read('user.ts')).to.equal('handwritten\n');

            await execAsync(`${command} --force`);

            expect(await ctx.read('user.ts')).to.contain('export type Schema');
        });

        withTmpDir.test('does not overwrite the input', async ctx => {
            await ctx.writeJson('user.json', userSchema);

            expect(
                await execFailure(
                    `./bin.mjs user.json -o user.json --force --write --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate types for user.json',
                    `Caused by: GeneverOutputError: The output is a schema the types are generated from: ${ctx.resolve('user.json')}`,
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        suite('--output -', () => {
            withTmpDir.test('prints the types, and writes nothing', async ctx => {
                await ctx.writeJson('user.json', userSchema);
                await execAsync(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`);
                const written = await ctx.read('user.ts');
                await rm(ctx.resolve('user.ts'));

                const result = await execAsync(
                    `CI=true ./bin.mjs user.json -o - --cwd ${ctx.tmpDir.path}`
                );

                expect(result).to.deep.equal({ stderr: '', stdout: written });
                expect(await readdir(ctx.tmpDir.path)).to.deep.equal(['user.json']);
            });

            withTmpDir.test('refuses options about the output file', async ctx => {
                await ctx.writeJson('user.json', userSchema);

                for (const [flag, name] of [
                    ['--write', '--write'],
                    ['--check', '--check'],
                    ['--ci', '--check'],
                    ['--dry-run', '--dry-run'],
                    ['--force', '--force'],
                    ['--manifest generated.json', '--manifest'],
                    ['--signed', '--signed'],
                ] as const) {
                    expect(
                        await execFailure(
                            `./bin.mjs user.json -o - ${flag} --cwd ${ctx.tmpDir.path}`
                        )
                    ).to.deep.equal({
                        code: 1,
                        stderr: `${name} is about the output file, which --output - doesn't write\n`,
                        stdout: '',
                    });
                }
            });

            withTmpDir.test('fails without a stack', async ctx => {
                const { code, stderr } = await execFailure(
                    `./bin.mjs user.json -o - --cwd ${ctx.tmpDir.path}`
                );

                expect(code).to.equal(1);
                expect(stderr).to.match(
                    /^Could not generate types for user\.json\nCaused by: Error: ENOENT[^\n]+\n$/v
                );
            });
        });

        withTmpDir.test('does not log files that are up to date', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await execAsync(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`);

            const result = await execAsync(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`);

            expect(result.stdout).to.equal('');
        });

        withTmpDir.test('--ci passes when up to date', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await execAsync(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`);

            const result = await execAsync(`./bin.mjs user.json --ci --cwd ${ctx.tmpDir.path}`);

            expect(result.stdout).to.equal('');
            expect(result.stderr).to.equal('');
        });

        for (const [where, env] of [
            ['in CI', inCi],
            ['outside of CI', withoutCi],
        ] as const) {
            for (const flags of ['', '--check', '--ci', '--dry-run --check']) {
                withTmpDir.test(
                    `checks with ${flags || 'no flag'} ${where}, and ends with how to write`,
                    async ctx => {
                        await ctx.writeJson('user.json', userSchema);

                        expect(
                            await execFailure(
                                `./bin.mjs user.json ${flags} --cwd ${ctx.tmpDir.path}`,
                                env
                            )
                        ).to.deep.equal({
                            code: 1,
                            stderr: [
                                `File ${ctx.resolve('user.ts')} not up to date. Reason: file-not-exist`,
                                'To update it, run the same command with --write',
                                '',
                            ].join('\n'),
                            stdout: '',
                        });
                        await expect(access(ctx.resolve('user.ts'))).to.be.rejectedWith(Error);
                    }
                );
            }

            for (const flag of ['--write', '--no-check', '--no-ci']) {
                withTmpDir.test(`writes with ${flag} ${where}`, async ctx => {
                    await ctx.writeJson('user.json', userSchema);

                    const { stdout } = await execAsync(
                        `./bin.mjs user.json ${flag} --cwd ${ctx.tmpDir.path}`,
                        { env }
                    );

                    expect(stdout).to.equal(`${ctx.resolve('user.ts')}\n`);
                    await access(ctx.resolve('user.ts'));
                });
            }

            withTmpDir.test(`--dry-run neither writes nor fails ${where}`, async ctx => {
                await ctx.writeJson('user.json', userSchema);

                const { stdout } = await execAsync(
                    `./bin.mjs user.json --dry-run --cwd ${ctx.tmpDir.path}`,
                    { env }
                );

                expect(stdout).to.equal(`${ctx.resolve('user.ts')}\n`);
                await expect(access(ctx.resolve('user.ts'))).to.be.rejectedWith(Error);
            });
        }

        for (const flags of ['--write --check', '--write --ci', '--write --no-ci']) {
            withTmpDir.test(`refuses ${flags}`, async ctx => {
                await ctx.writeJson('user.json', userSchema);

                const { code, stderr } = await execFailure(
                    `./bin.mjs user.json ${flags} --cwd ${ctx.tmpDir.path}`
                );

                expect(code).to.equal(1);
                expect(stderr).to.contain('mutually exclusive');
                await expect(access(ctx.resolve('user.ts'))).to.be.rejectedWith(Error);
            });
        }

        withTmpDir.test(
            '--manifest refuses to overwrite an edited file, unless --force',
            async ctx => {
                await ctx.writeJson('user.json', userSchema);
                const command = `./bin.mjs user.json --manifest generated.json --write --cwd ${ctx.tmpDir.path}`;
                await execAsync(command);
                await writeFile(ctx.resolve('user.ts'), 'handwritten\n');

                expect(await execFailure(command)).to.deep.equal({
                    code: 1,
                    stderr: [
                        'The output file may hold edits, so it was not overwritten. Pass --force to overwrite it, or --output to write another',
                        `Caused by: PopulateFilesOwnershipError: File ${ctx.resolve('user.ts')} was edited since it was generated. Pass \`force\` to overwrite it.`,
                        '',
                    ].join('\n'),
                    stdout: '',
                });
                expect(await ctx.read('user.ts')).to.equal('handwritten\n');

                await execAsync(`${command} --force`);

                expect(await ctx.read('user.ts')).to.contain('export type Schema');
            }
        );

        withTmpDir.test('fails on a missing input, without a stack', async ctx => {
            expect(
                await execFailure(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`)
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate types for user.json',
                    `Caused by: Error: ENOENT: no such file or directory, open '${ctx.resolve('user.json')}'`,
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test('fails on input that is not JSON, without a stack', async ctx => {
            await writeFile(ctx.resolve('user.json'), '{');

            const { code, stderr } = await execFailure(
                `./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`
            );

            expect(code).to.equal(1);
            expect(stderr).to.match(
                /^Could not generate types for user\.json\nCaused by: SyntaxError: [^\n]+\n$/v
            );
        });

        withTmpDir.test('fails on a --cwd that does not exist, without a stack', async ctx => {
            expect(
                await execFailure(`./bin.mjs user.json --write --cwd ${ctx.resolve('nowhere')}`)
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Invalid --cwd',
                    `Caused by: Error: Directory not found: ${ctx.resolve('nowhere')}`,
                    `Caused by: Error: ENOENT: no such file or directory, stat '${ctx.resolve('nowhere')}'`,
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test('fails on a --manifest that is not one, without a stack', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await ctx.writeJson('manifest.json', {});

            expect(
                await execFailure(
                    `./bin.mjs user.json --write --manifest manifest.json --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: 'Invalid --manifest\nCaused by: GeneratedSignatureManifestError: Invalid generated-signature manifest: unsupported version undefined\n',
                stdout: '',
            });
        });

        withTmpDir.test("keeps the stack of an error in the project's own config", async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await writeFile(
                ctx.resolve('prettier.config.mjs'),
                "throw new Error('The config is broken');"
            );

            const { code, stderr } = await execFailure(
                `cd ${ctx.tmpDir.path} && ${Path.resolve('bin.mjs')} user.json --write`
            );

            expect(code).to.equal(1);
            expect(stderr).to.contain('Error: The config is broken');
            expect(stderr).to.contain('prettier.config.mjs:1:7');
        });

        withTmpDir.test('fails on an invalid schema', async ctx => {
            await ctx.writeJson('user.json', {
                type: 'object',
                properties: { a: { type: 'foo' } },
            });

            expect(
                await execFailure(`./bin.mjs user.json --write --cwd ${ctx.tmpDir.path}`)
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate types for user.json',
                    'Caused by: GeneverInvalidSchemaError: type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/a/type)',
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test('OpenAPI document', async ctx => {
            await ctx.writeJson('openapi.json', {
                openapi: '3.0.3',
                info: { title: 'API', version: '1.0.0' },
                paths: {},
                components: { schemas: { User: userSchema } },
            });

            await execAsync(`./bin.mjs openapi.json --write --cwd ${ctx.tmpDir.path}`);

            expect(await ctx.read('openapi.ts')).to.contain('export type User');
        });

        withTmpDir.test('--typed-min-items', async ctx => {
            await ctx.writeJson('user.json', { type: 'array', minItems: 1 });

            await execAsync(
                `./bin.mjs user.json --write --typed-min-items 0 --cwd ${ctx.tmpDir.path}`
            );

            expect(await ctx.read('user.ts')).not.to.contain('[unknown');
        });

        withTmpDir.test('--typed-min-items that is not a count', async ctx => {
            await ctx.writeJson('user.json', { type: 'array', minItems: 1 });

            expect(
                await execFailure(
                    `./bin.mjs user.json --write --typed-min-items -1 --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: 'Invalid --typed-min-items\nCaused by: TypeError: typedMinItems must be a non-negative integer, got -1\n',
                stdout: '',
            });
        });

        withTmpDir.test('--allow-keyword, once for each keyword', async ctx => {
            await ctx.writeJson('user.json', { ...userSchema, foo: 1, bar: 2, baz: 3 });

            // Before the input, which it doesn't take as another
            const command = `./bin.mjs --write --cwd ${ctx.tmpDir.path} --allow-keyword foo`;
            expect(await execFailure(`${command} user.json`)).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate types for user.json. If a keyword is one your tools add, allow it with --allow-keyword. For a schema you do not control, pass --no-strict',
                    'Caused by: GeneverStrictModeError: Unknown keyword "bar" (at #/bar)',
                    'and 1 more:',
                    '- Unknown keyword "baz" (at #/baz)',
                    '',
                ].join('\n'),
                stdout: '',
            });
            await execAsync(`${command} --allow-keyword bar --allow-keyword baz user.json`);
            expect(await ctx.read('user.ts')).to.contain('export type Schema');
        });

        withTmpDir.test('--no-strict with --allow-keyword', async ctx => {
            await ctx.writeJson('user.json', userSchema);

            expect(
                await execFailure(
                    `./bin.mjs user.json --write --no-strict --allow-keyword foo --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: '--allow-keyword is about strict mode, which --no-strict disables\n',
                stdout: '',
            });
        });

        withTmpDir.test('--no-strict', async ctx => {
            await ctx.writeJson('user.json', { type: 'string', unknownKeyword: true });

            await execAsync(`./bin.mjs user.json --write --no-strict --cwd ${ctx.tmpDir.path}`);

            expect(await ctx.read('user.ts')).to.contain('export type Schema');
        });

        withTmpDir.test('--open-api-30', async ctx => {
            await ctx.writeJson('user.json', { type: 'string', nullable: true });

            await execAsync(`./bin.mjs user.json --write --open-api-30 --cwd ${ctx.tmpDir.path}`);

            expect(await ctx.read('user.ts')).to.contain('null');
        });

        suite('URLs', () => {
            /**
             * Generate types for a schema that references the test server.
             *
             * @param ctx - test context
             * @param flags - CLI flags
             * @returns stdout and stderr
             */
            const generateRemote = async (
                ctx: TmpDirContext,
                flags: string
            ): Promise<{ stderr: string; stdout: string }> => {
                const server = await startSchemaServer();
                try {
                    await ctx.writeJson('user.json', { $ref: `${server.url}/remote.json` });
                    return await execAsync(
                        `./bin.mjs user.json --write ${flags} --cwd ${ctx.tmpDir.path}`
                    );
                } finally {
                    await server.close();
                }
            };

            withTmpDir.test('--fetch-host', async ctx => {
                await generateRemote(ctx, '--fetch-host example.test --fetch-host 127.0.0.1');

                expect(await ctx.read('user.ts')).to.contain('export type Remote');
            });

            withTmpDir.test('--fetch-host before the input', async ctx => {
                await ctx.writeJson('user.json', userSchema);

                await execAsync(
                    `./bin.mjs --write --cwd ${ctx.tmpDir.path} --fetch-host example.test user.json`
                );

                expect(await ctx.read('user.ts')).to.contain('export type Schema');
            });

            withTmpDir.test('--fetch-host fails on other hosts', async ctx => {
                const thrown: unknown = await expect(
                    generateRemote(ctx, '--fetch-host example.test')
                ).to.be.rejectedWith(Error);
                expect(thrown).to.have.property('stderr').that.includes('not an allowed host');
            });

            withTmpDir.test('--fetch-host that is not a host', async ctx => {
                await ctx.writeJson('user.json', userSchema);

                expect(
                    await execFailure(
                        `./bin.mjs user.json --write --fetch-host 'a b' --cwd ${ctx.tmpDir.path}`
                    )
                ).to.deep.equal({
                    code: 1,
                    stderr: 'Invalid --fetch-host\nCaused by: TypeError: Not a host: "a b"\n',
                    stdout: '',
                });
            });

            withTmpDir.test('--no-fetch', async ctx => {
                const thrown: unknown = await expect(
                    generateRemote(ctx, '--no-fetch')
                ).to.be.rejectedWith(Error);
                expect(thrown).to.have.property('stderr').that.includes('disabled');
            });

            withTmpDir.test('--no-fetch with --fetch-host', async ctx => {
                await ctx.writeJson('user.json', userSchema);

                const thrown: unknown = await expect(
                    execAsync(
                        `./bin.mjs user.json --write --no-fetch --fetch-host example.test --cwd ${ctx.tmpDir.path}`
                    )
                ).to.be.rejectedWith(Error);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.equals('--fetch-host loads URLs, which --no-fetch disables\n');
                await expect(access(ctx.resolve('user.ts'))).to.be.rejectedWith(Error);
            });
        });
    });
});
