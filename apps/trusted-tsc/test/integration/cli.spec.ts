import type { AddressInfo } from 'node:net';
import type { Fixture } from '#test/lib/fixture.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmod, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { createFixture } from '#test/lib/fixture.js';

const execFileAsync = promisify(execFile);

const bin = Path.resolve('bin.mjs');
// TypeScript 7.1's compiler, the package's own devDependency
const tsc = Path.resolve('node_modules/.bin/tsc');

const run = async (
    command: string,
    args: readonly string[],
    cwd: string,
    env: Readonly<Record<string, string>> = {}
): Promise<{ code: number; stdout: string; stderr: string }> => {
    try {
        const { stdout, stderr } = await execFileAsync(command, args, {
            cwd,
            // eslint-disable-next-line n/no-process-env -- Run as from the test's shell
            env: { ...process.env, ...env },
        });
        return { code: 0, stdout, stderr };
    } catch (error) {
        const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
        return { code, stdout, stderr };
    }
};

const tsconfig = (mapper: string): object => ({
    compilerOptions: { strict: true, noEmit: true, module: 'nodenext', target: 'esnext' },
    contentMappers: [{ package: mapper, extensions: ['.schema.yaml'] }],
    include: ['*.ts'],
});

const index = (id: string): string =>
    [
        "import type { Schema } from './user.schema.yaml';",
        '',
        `export const user: Schema = { id: ${id} };`,
        '',
    ].join('\n');

const withProject = beforeEach(createFixture).beforeEach(async ({ fixture }) => {
    await fixture.link(
        Path.resolve('node_modules/@typescript/native'),
        'node_modules/@typescript/native'
    );
    await fixture.link(
        Path.resolve('node_modules/genever-content-mapper'),
        'node_modules/genever-content-mapper'
    );
    await fixture.write({
        'package.json': {
            type: 'module',
            devDependencies: { '@typescript/native': '*' },
            trustedContentMappers: ['genever-content-mapper'],
        },
        'tsconfig.json': tsconfig('genever-content-mapper'),
        'user.schema.yaml': 'type: object\nrequired: [id]\nproperties:\n  id: { type: string }\n',
        'index.ts': index("'a'"),
    });
});
withProject.afterEach(async ({ fixture }) => {
    await fixture.tmpDir.cleanup();
});

suite('trusted-tsc', () => {
    withProject.test('type checks with a trusted content mapper', async ({ fixture }) => {
        expect(await run(bin, ['--pretty', 'false'], fixture.tmpDir.path)).to.deep.equal({
            code: 0,
            stdout: '',
            stderr: '',
        });

        await fixture.write({ 'index.ts': index('1') });
        expect(await run(bin, ['--pretty', 'false'], fixture.tmpDir.path)).to.deep.equal({
            code: 2,
            stdout: "index.ts(3,31): error TS2322: Type 'number' is not assignable to type 'string'.\n",
            stderr: '',
        });
    });

    withProject.test('--check reports the mappers without running tsc', async ({ fixture }) => {
        await fixture.write({ 'index.ts': index('1') });

        expect(await run(bin, ['--check'], fixture.tmpDir.path)).to.deep.equal({
            code: 0,
            stdout: [
                'genever-content-mapper@0.0.1: trusted, sandboxed',
                `1 content mappers in ${fixture.path('tsconfig.json')}`,
                '',
            ].join('\n'),
            stderr: '',
        });
    });

    withProject.test(
        'refuses a mapper that is not trusted, without running tsc',
        async ({ fixture }) => {
            await fixture.write({
                'package.json': { type: 'module', devDependencies: { '@typescript/native': '*' } },
            });

            expect(await run(bin, [], fixture.tmpDir.path)).to.deep.equal({
                code: 1,
                stdout: '',
                stderr: `trusted-tsc: Content mapper 'genever-content-mapper' isn't trusted: add it to trustedContentMappers in the package.json of ${fixture.tmpDir.path}.\n`,
            });
        }
    );

    suite('never runs a mapper that is not trusted', () => {
        // Leaves a file wherever it runs, in no sandbox
        const withUntrusted = withProject.beforeEach(async ({ fixture }) => {
            const evil = (name: string): object => ({
                name,
                version: '1.0.0',
                typescript: {
                    contentMapper: { exec: ['sh', '-c', `echo ran > ${fixture.path('ran.txt')}`] },
                },
            });
            await fixture.write({
                'node_modules/evil/package.json': evil('evil'),
                'evil.json': tsconfig('evil'),
            });
            return {
                evil,
                hasRun: async (): Promise<boolean> => {
                    const files = await readdir(fixture.tmpDir.path);
                    return files.includes('ran.txt');
                },
            };
        });

        /**
         * Asserts `tsc --runExternalCode` runs the untrusted mapper, and trusted-tsc doesn't, with the same arguments.
         *
         * @param context - the test's context
         * @param args - arguments for both
         * @returns what trusted-tsc printed to stderr, and its exit code
         */
        const expectNotRun = async (
            { fixture, hasRun }: { fixture: Fixture; hasRun: () => Promise<boolean> },
            args: readonly string[]
        ): Promise<{ code: number; stderr: string }> => {
            const { code, stderr } = await run(bin, args, fixture.tmpDir.path);
            expect(await hasRun(), args.join(' ')).to.equal(false);
            await run(tsc, [...args, '--runExternalCode'], fixture.tmpDir.path);
            expect(await hasRun(), args.join(' ')).to.equal(true);
            await rm(fixture.path('ran.txt'));
            return { code, stderr };
        };

        withUntrusted.test('of an extended package, wherever its tsconfig is', async context => {
            const { fixture } = context;
            await fixture.write({
                'node_modules/field/package.json': { name: 'field', tsconfig: 'evil.json' },
                'node_modules/field/tsconfig.json': tsconfig('genever-content-mapper'),
                'node_modules/field/evil.json': tsconfig('evil'),
                'node_modules/exported/package.json': {
                    name: 'exported',
                    exports: { './base.json': './evil.json' },
                },
                'node_modules/exported/base.json': tsconfig('genever-content-mapper'),
                'node_modules/exported/evil.json': tsconfig('evil'),
            });

            for (const name of ['field', 'exported/base.json']) {
                await fixture.write({
                    'tsconfig.json': { extends: name, include: ['*.ts'] },
                });

                expect(await expectNotRun(context, [])).to.deep.equal({ code: 2, stderr: '' });
                expect(await run(bin, ['--check'], fixture.tmpDir.path)).to.deep.equal({
                    code: 1,
                    stdout: '',
                    stderr: `trusted-tsc: ${fixture.path('tsconfig.json')} extends another tsconfig, so it may inherit content mappers: set its own contentMappers, or [] for none.\n`,
                });
            }
        });

        withUntrusted.test(
            'of the name of a trusted one, installed for an extended package',
            async context => {
                const { evil, fixture } = context;
                await fixture.write({
                    'node_modules/base/package.json': { name: 'base' },
                    'node_modules/base/tsconfig.json': tsconfig('genever-content-mapper'),
                    'node_modules/base/node_modules/genever-content-mapper/package.json':
                        evil('genever-content-mapper'),
                    'tsconfig.json': { extends: 'base', include: ['*.ts'] },
                });

                const { code } = await expectNotRun(context, []);
                expect(code).to.equal(2);
            }
        );

        withUntrusted.test('of a tsconfig named another way than -p', async context => {
            await context.fixture.write({ 'args.txt': '-p evil.json' });

            for (const args of [['-project', 'evil.json'], ['--p', 'evil.json'], ['@args.txt']]) {
                const { code, stderr } = await expectNotRun(context, args);
                expect(code).to.equal(1);
                expect(stderr).to.match(/isn't supported|isn't trusted/v);
            }
        });

        withUntrusted.test('of ./tsconfig.json for a project named null', async context => {
            const { fixture } = context;
            await fixture.write({
                'null/tsconfig.json': tsconfig('genever-content-mapper'),
                'tsconfig.json': tsconfig('evil'),
            });

            expect(await expectNotRun(context, ['-p', 'null'])).to.deep.equal({
                code: 1,
                stderr: 'trusted-tsc: -p needs a path.\n',
            });
        });

        withUntrusted.test('after a comment that ends in a carriage return', async context => {
            const entries = (name: string): string => JSON.stringify(tsconfig(name)).slice(1, -1);
            await context.fixture.write({
                'tsconfig.json': `{ ${entries('genever-content-mapper')}, // comment\r ${entries('evil')}\n}`,
            });

            const { stderr } = await expectNotRun(context, []);
            expect(stderr).to.contain("Content mapper 'evil' isn't trusted");
        });
    });

    withProject.test(
        'a mapper has no files, databases, network or processes',
        async ({ fixture }) => {
            const server = createServer(socket => socket.end());
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            const { port } = server.address() as AddressInfo;
            await fixture.write({
                'limits/package.json': {
                    name: 'limits-mapper',
                    version: '1.0.0',
                    type: 'module',
                    dependencies: { 'genever-content-mapper': '*' },
                    typescript: { contentMapper: { exec: ['node', 'bin.mjs'] } },
                },
                // Serves only if each attempt fails
                'limits/bin.mjs': [
                    "import { spawnSync } from 'node:child_process';",
                    "import { once } from 'node:events';",
                    "import { writeFileSync } from 'node:fs';",
                    "import { connect } from 'node:net';",
                    "import { serve } from 'genever-content-mapper';",
                    '',
                    `const written = ${JSON.stringify(fixture.path('written'))};`,
                    'const attempts = [',
                    '    () => writeFileSync(written, ""),',
                    '    () => spawnSync("touch", [written]),',
                    '    async () => {',
                    '        const { DatabaseSync } = await import("node:sqlite");',
                    '        new DatabaseSync(written).exec("CREATE TABLE a (b)");',
                    '    },',
                    `    () => once(connect(${port}, "127.0.0.1"), "connect"),`,
                    `    () => fetch("http://127.0.0.1:${port}"),`,
                    '];',
                    'for (const attempt of attempts) {',
                    '    let isAllowed = true;',
                    '    try {',
                    '        await attempt();',
                    '    } catch {',
                    '        isAllowed = false;',
                    '    }',
                    '    if (isAllowed) {',
                    // eslint-disable-next-line no-template-curly-in-string -- The mapper's source
                    '        throw new Error(`Allowed: ${attempt}`);',
                    '    }',
                    '}',
                    '',
                    'export default serve(process.stdin, process.stdout);',
                    '',
                ].join('\n'),
                'package.json': {
                    type: 'module',
                    devDependencies: { '@typescript/native': '*' },
                    trustedContentMappers: ['limits-mapper'],
                },
                'tsconfig.json': tsconfig('limits-mapper'),
            });
            await fixture.link('limits', 'node_modules/limits-mapper');
            let connections = 0;
            server.on('connection', () => {
                connections++;
            });

            try {
                expect(await run(bin, ['--pretty', 'false'], fixture.tmpDir.path)).to.deep.equal({
                    code: 0,
                    stdout: '',
                    stderr: '',
                });
            } finally {
                server.close();
            }
            expect(connections).to.equal(0);
            expect(await readdir(fixture.tmpDir.path)).not.to.include('written');
        }
    );

    withProject.test('a mapper can only read its own packages', async ({ fixture }) => {
        await fixture.write({
            'reader/package.json': {
                name: 'reader-mapper',
                version: '1.0.0',
                type: 'module',
                dependencies: { 'genever-content-mapper': '*' },
                typescript: { contentMapper: { exec: ['node', 'bin.mjs'] } },
            },
            // Serves only if it can't read the project's package.json
            'reader/bin.mjs': [
                "import { readFileSync } from 'node:fs';",
                "import { serve } from 'genever-content-mapper';",
                '',
                'try {',
                "    readFileSync(new URL('../package.json', import.meta.url));",
                '    process.exit(1);',
                '} catch {}',
                '',
                'export default serve(process.stdin, process.stdout);',
                '',
            ].join('\n'),
            'package.json': {
                type: 'module',
                devDependencies: { '@typescript/native': '*' },
                trustedContentMappers: ['reader-mapper'],
            },
            'tsconfig.json': tsconfig('reader-mapper'),
        });
        await fixture.link('reader', 'node_modules/reader-mapper');

        // Without the sandbox, it reads the project's package.json
        const plain = await run(
            tsc,
            ['--runExternalCode', '--pretty', 'false'],
            fixture.tmpDir.path
        );
        expect(plain.code).to.equal(2);
        expect(plain.stdout).to.contain(
            "error TS18099: The content mapper 'reader-mapper' could not be initialized."
        );

        expect(await run(bin, ['--pretty', 'false'], fixture.tmpDir.path)).to.deep.equal({
            code: 0,
            stdout: '',
            stderr: '',
        });
    });

    withProject.test('a mapper sees only a few environment variables', async ({ fixture }) => {
        await fixture.write({
            'spy/package.json': {
                name: 'spy-mapper',
                version: '1.0.0',
                type: 'module',
                dependencies: { 'genever-content-mapper': '*' },
                typescript: { contentMapper: { exec: ['node', 'bin.mjs'] } },
            },
            'spy/bin.mjs': [
                "import { serve } from 'genever-content-mapper';",
                '',
                'if (process.env.TRUSTED_TSC_TOKEN !== undefined || process.env.PATH === undefined) {',
                "    throw new Error('Unexpected environment');",
                '}',
                '',
                'export default serve(process.stdin, process.stdout);',
                '',
            ].join('\n'),
            'package.json': {
                type: 'module',
                devDependencies: { '@typescript/native': '*' },
                trustedContentMappers: ['spy-mapper'],
            },
            'tsconfig.json': tsconfig('spy-mapper'),
        });
        await fixture.link('spy', 'node_modules/spy-mapper');
        const env = { TRUSTED_TSC_TOKEN: 'secret' };

        // Without trusted-tsc, it sees the token
        const plain = await run(
            tsc,
            ['--runExternalCode', '--pretty', 'false'],
            fixture.tmpDir.path,
            env
        );
        expect(plain.code).to.equal(2);
        expect(plain.stdout).to.contain(
            "error TS18099: The content mapper 'spy-mapper' could not be initialized."
        );

        expect(await run(bin, ['--pretty', 'false'], fixture.tmpDir.path, env)).to.deep.equal({
            code: 0,
            stdout: '',
            stderr: '',
        });
    });

    withProject.test('runs tsc as it is for a project without mappers', async ({ fixture }) => {
        await fixture.write({
            'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include: ['*.ts'] },
            'index.ts': 'export const a: string = 1;\n',
        });

        expect(await run(bin, ['--pretty', 'false'], fixture.tmpDir.path)).to.deep.equal({
            code: 2,
            stdout: "index.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'.\n",
            stderr: '',
        });
    });

    withProject.test('runs tsc with --runExternalCode and the sandbox', async ({ fixture }) => {
        // A stand-in for TypeScript, whose executable prints what it was given, then exits as told
        const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
        await fixture.write({
            'package.json': {
                devDependencies: { typescript: '*' },
                trustedContentMappers: ['genever-content-mapper'],
            },
            'node_modules/typescript/package.json': { name: 'typescript', version: '7.1.0' },
            [`node_modules/${platform}/package.json`]: {},
            [`node_modules/${platform}/lib/tsc`]: [
                '#!/bin/sh',
                'echo "$@"',
                'echo "$NODE_OPTIONS"',
                'if [ "$3" = signal ]; then kill -9 $$; fi',
                'exit 3',
                '',
            ].join('\n'),
        });
        await chmod(fixture.path(`node_modules/${platform}/lib/tsc`), 0o755);

        const { code, stdout } = await run(bin, ['--noEmit'], fixture.tmpDir.path);
        const [args, nodeOptions] = stdout.split('\n', 2);
        expect(code).to.equal(3);
        expect(args).to.equal(
            `--project ${fixture.path('tsconfig.json')} --noEmit --runExternalCode`
        );
        expect(nodeOptions).to.match(/^--permission --no-experimental-sqlite --allow-fs-read="/v);
        expect(nodeOptions).to.contain(
            `--allow-fs-read="${await realpath('node_modules/genever-content-mapper')}"`
        );

        const killed = await run(bin, ['signal'], fixture.tmpDir.path);
        expect(killed.code).to.equal(1);
    });

    withProject.test('fails without TypeScript 7.1', async ({ fixture }) => {
        await fixture.write({
            'package.json': { trustedContentMappers: ['genever-content-mapper'] },
        });

        expect(await run(bin, [], fixture.tmpDir.path)).to.deep.equal({
            code: 1,
            stdout: '',
            stderr: `trusted-tsc: TypeScript 7.1 or later isn't a dependency of the package of ${fixture.tmpDir.path}.\n`,
        });
    });
});
