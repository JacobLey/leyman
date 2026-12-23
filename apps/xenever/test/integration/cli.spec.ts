import { exec } from 'node:child_process';
import { access, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { formatText } from 'format-file';
import { parseManifest, verify } from 'generated-signature';
import { beforeEach, suite, test } from 'mocha-chain';
import { generate, loadXsd } from 'xenever/xsd';
import { createTmpDir } from './lib/fixtures.js';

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

        expect(result.stdout).to.contain('Check the TypeScript schema');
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

        withTmpDir.test('writes the output next to the XSD, and logs the file', async ctx => {
            const result = await execAsync(`./bin.mjs main.xsd --write --cwd ${ctx.tmpDir.path}`);

            expect(result.stdout).to.equal(`${ctx.resolve('main.ts')}\n`);
            expect(result.stderr).to.equal('');
            expect(await ctx.read('main.ts')).to.contain('export const order');
        });

        withTmpDir.test('-o', async ctx => {
            await execAsync(
                `./bin.mjs main.xsd -o types/order.ts --write --cwd ${ctx.tmpDir.path}`
            );

            await access(ctx.resolve('types/order.ts'));
        });

        withTmpDir.test('--bigint and --ordered', async ctx => {
            await execAsync(
                `./bin.mjs main.xsd --bigint --ordered order --write --cwd ${ctx.tmpDir.path}`
            );

            expect(await ctx.read('main.ts')).to.equal(
                await formatText(
                    generate(
                        await loadXsd(ctx.resolve('main.xsd'), { bigint: true, ordered: ['order'] })
                    ).text,
                    { ext: '.ts' }
                )
            );
        });

        withTmpDir.test('--unsafe-ignore-derived-types', async ctx => {
            await ctx.write(
                'shapes.xsd',
                `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
                    <xs:complexType name="Shape"/>
                    <xs:complexType name="Circle"><xs:complexContent><xs:extension base="Shape"/></xs:complexContent></xs:complexType>
                    <xs:element name="shape" type="Shape"/>
                </xs:schema>`
            );

            await execAsync(
                `./bin.mjs shapes.xsd --unsafe-ignore-derived-types --write --cwd ${ctx.tmpDir.path}`
            );

            const written = await ctx.read('shapes.ts');
            expect(written).not.to.contain('types:');
            expect(written).to.equal(
                await formatText(
                    generate(
                        await loadXsd(ctx.resolve('shapes.xsd'), {
                            unsafeIgnoreDerivedTypes: true,
                        })
                    ).text,
                    { ext: '.ts' }
                )
            );
        });

        withTmpDir.test('--catalog', async ctx => {
            await ctx.edit('main.xsd', 'common.xsd', 'https://example.test/c.xsd?v=1');
            await ctx.write('schemas/common.xsd', await ctx.read('common.xsd'));

            await execAsync(
                `./bin.mjs main.xsd --catalog 'https://example.test/c.xsd?v=1=schemas/common.xsd' --write --cwd ${ctx.tmpDir.path}`
            );

            await access(ctx.resolve('main.ts'));
        });

        withTmpDir.test('--catalog fails on an entry without a path', async ctx => {
            expect(
                await execFailure(
                    `./bin.mjs main.xsd --catalog urn:common --write --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: '--catalog "urn:common" is not <location>=<path>\n',
                stdout: '',
            });
            await expect(access(ctx.resolve('main.ts'))).to.be.rejectedWith(Error);
        });

        withTmpDir.test('--catalog fails on an entry without a location', async ctx => {
            const thrown: unknown = await expect(
                execAsync(`./bin.mjs main.xsd --catalog =a.xsd --write --cwd ${ctx.tmpDir.path}`)
            ).to.be.rejectedWith(Error);
            expect(thrown).to.have.property('stderr').that.includes('is not <location>=<path>');
        });

        withTmpDir.test('--catalog fails on a location mapped twice', async ctx => {
            const thrown: unknown = await expect(
                execAsync(
                    `./bin.mjs main.xsd --catalog a=b.xsd --catalog a=c.xsd --write --cwd ${ctx.tmpDir.path}`
                )
            ).to.be.rejectedWith(Error);
            expect(thrown).to.have.property('stderr').that.includes('--catalog maps "a" twice');
        });

        withTmpDir.test('--signed and --force', async ctx => {
            await writeFile(ctx.resolve('main.ts'), 'handwritten\n');

            await execAsync(`./bin.mjs main.xsd --signed --force --write --cwd ${ctx.tmpDir.path}`);

            expect(verify(await ctx.read('main.ts'))).to.deep.equal({ status: 'valid' });
        });

        withTmpDir.test('--manifest', async ctx => {
            await execAsync(
                `./bin.mjs main.xsd --manifest manifest.json --write --cwd ${ctx.tmpDir.path}`
            );

            const { files } = parseManifest(await ctx.read('manifest.json'));
            expect(files['main.ts']?.inputs).to.include.keys('./main.xsd', './common.xsd');
        });

        withTmpDir.test('does not log files that are up to date', async ctx => {
            await execAsync(`./bin.mjs main.xsd --write --cwd ${ctx.tmpDir.path}`);

            const result = await execAsync(`./bin.mjs main.xsd --write --cwd ${ctx.tmpDir.path}`);

            expect(result.stdout).to.equal('');
        });

        withTmpDir.test('--check passes when up to date', async ctx => {
            await execAsync(`./bin.mjs main.xsd --write --cwd ${ctx.tmpDir.path}`);

            const result = await execAsync(`./bin.mjs main.xsd --check --cwd ${ctx.tmpDir.path}`);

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
                        expect(
                            await execFailure(
                                `./bin.mjs main.xsd ${flags} --cwd ${ctx.tmpDir.path}`,
                                env
                            )
                        ).to.deep.equal({
                            code: 1,
                            stderr: [
                                `File ${ctx.resolve('main.ts')} not up to date. Reason: file-not-exist`,
                                'To update it, run the same command with --write',
                                '',
                            ].join('\n'),
                            stdout: '',
                        });
                        await expect(access(ctx.resolve('main.ts'))).to.be.rejectedWith(Error);
                    }
                );
            }

            for (const flag of ['--write', '--no-check', '--no-ci']) {
                withTmpDir.test(`writes with ${flag} ${where}`, async ctx => {
                    const { stdout } = await execAsync(
                        `./bin.mjs main.xsd ${flag} --cwd ${ctx.tmpDir.path}`,
                        { env }
                    );

                    expect(stdout).to.equal(`${ctx.resolve('main.ts')}\n`);
                    await access(ctx.resolve('main.ts'));
                });
            }

            withTmpDir.test(`--dry-run neither writes nor fails ${where}`, async ctx => {
                const { stdout } = await execAsync(
                    `./bin.mjs main.xsd --dry-run --cwd ${ctx.tmpDir.path}`,
                    { env }
                );

                expect(stdout).to.equal(`${ctx.resolve('main.ts')}\n`);
                await expect(access(ctx.resolve('main.ts'))).to.be.rejectedWith(Error);
            });
        }

        for (const flags of ['--write --check', '--write --ci', '--write --no-ci']) {
            withTmpDir.test(`refuses ${flags}`, async ctx => {
                const { code, stderr } = await execFailure(
                    `./bin.mjs main.xsd ${flags} --cwd ${ctx.tmpDir.path}`
                );

                expect(code).to.equal(1);
                expect(stderr).to.contain('mutually exclusive');
                await expect(access(ctx.resolve('main.ts'))).to.be.rejectedWith(Error);
            });
        }

        withTmpDir.test(
            '--manifest refuses to overwrite an edited file, without a stack',
            async ctx => {
                const command = `./bin.mjs main.xsd --manifest manifest.json --write --cwd ${ctx.tmpDir.path}`;
                await execAsync(command);
                await writeFile(ctx.resolve('main.ts'), 'handwritten\n');

                expect(await execFailure(command)).to.deep.equal({
                    code: 1,
                    stderr: [
                        'The output file may hold edits, so it was not overwritten. Pass --force to overwrite it',
                        `Caused by: PopulateFilesOwnershipError: File ${ctx.resolve('main.ts')} was edited since it was generated. Pass \`force\` to overwrite it.`,
                        '',
                    ].join('\n'),
                    stdout: '',
                });
            }
        );

        withTmpDir.test('fails on a --manifest that is not one, without a stack', async ctx => {
            await ctx.write('manifest.json', '{}');

            expect(
                await execFailure(
                    `./bin.mjs main.xsd --write --manifest manifest.json --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: 'Invalid --manifest\nCaused by: GeneratedSignatureManifestError: Invalid generated-signature manifest: unsupported version undefined\n',
                stdout: '',
            });
        });

        withTmpDir.test('fails on an output that is a directory, without a stack', async ctx => {
            expect(
                await execFailure(`./bin.mjs main.xsd --write -o . --cwd ${ctx.tmpDir.path}`)
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate a schema for main.xsd',
                    `Caused by: Error: EISDIR: illegal operation on a directory, read '${ctx.tmpDir.path}'`,
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test("keeps the stack of an error in the project's own config", async ctx => {
            await ctx.write('prettier.config.mjs', "throw new Error('The config is broken');");

            const { code, stderr } = await execFailure(
                `cd ${ctx.tmpDir.path} && ${Path.resolve('bin.mjs')} main.xsd --write`
            );

            expect(code).to.equal(1);
            expect(stderr).to.contain('Error: The config is broken');
            expect(stderr).to.contain('prettier.config.mjs:1:7');
        });

        test('--cwd fails on a directory that does not exist', async () => {
            const directory = Path.resolve('missing-directory');

            expect(
                await execFailure('./bin.mjs main.xsd --write --cwd ./missing-directory')
            ).to.deep.include({
                code: 1,
                stderr: [
                    'Invalid --cwd',
                    `Caused by: Error: Directory not found: ${directory}`,
                    `Caused by: Error: ENOENT: no such file or directory, stat '${directory}'`,
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test('fails on an --ordered that names nothing, without a stack', async ctx => {
            expect(
                await execFailure(
                    `./bin.mjs main.xsd --ordered '{urn:x}order' --write --cwd ${ctx.tmpDir.path}`
                )
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate a schema for main.xsd',
                    'Caused by: XeneverOptionError: `ordered` names "{urn:x}order", which is neither a type nor a global element. Names use Clark notation, {namespace}local, or local alone for no namespace: did you mean "order"?',
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test('fails on a missing input, without a stack', async ctx => {
            expect(
                await execFailure(`./bin.mjs missing.xsd --write --cwd ${ctx.tmpDir.path}`)
            ).to.deep.equal({
                code: 1,
                stderr: [
                    'Could not generate a schema for missing.xsd',
                    `Caused by: XeneverLoadError: Could not read the schema (at ${ctx.resolve('missing.xsd')})`,
                    `Caused by: Error: ENOENT: no such file or directory, open '${ctx.resolve('missing.xsd')}'`,
                    '',
                ].join('\n'),
                stdout: '',
            });
        });

        withTmpDir.test('--ci, which --check aliases, passes when up to date', async ctx => {
            await execAsync(`./bin.mjs main.xsd --no-ci --cwd ${ctx.tmpDir.path}`);

            const result = await execAsync(`./bin.mjs main.xsd --ci --cwd ${ctx.tmpDir.path}`);

            expect(result.stdout).to.equal('');
            expect(result.stderr).to.equal('');
        });

        withTmpDir.test('fails on an invalid schema, saying where', async ctx => {
            await ctx.edit('common.xsd', 'xs:token', 'xs:nope');

            const { code, stderr } = await execFailure(
                `./bin.mjs main.xsd --write --cwd ${ctx.tmpDir.path}`
            );

            expect(code).to.equal(1);
            expect(stderr).to.match(
                /^Could not generate a schema for main\.xsd\nCaused by: XeneverInvalidSchemaError: [^\n]+\n$/v
            );
            expect(stderr).to.contain(`in ${ctx.resolve('common.xsd')}, line 2`);
        });
    });
});
