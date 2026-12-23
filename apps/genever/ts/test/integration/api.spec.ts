import { symlink, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { verify } from 'generated-signature';
import { geneverFile, GeneverOutputError, GeneverStrictModeError } from 'genever';
import { beforeEach, suite } from 'mocha-chain';
import { PopulateFilesCheckError, PopulateFilesOwnershipError } from 'populate-files';
import { normalizeModule } from '#test/lib/expect-generated.js';
import { typeCheck } from '#test/lib/type-check.js';
import { createTmpDir, userSchema } from './lib/fixtures.js';

suite('geneverFile', () => {
    const withTmpDir = beforeEach(createTmpDir);
    withTmpDir.afterEach(async ctx => {
        await ctx.tmpDir.cleanup();
    });

    withTmpDir.test('writes formatted types that compile', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        const result = await geneverFile(ctx.resolve('user.json'), { check: false });

        expect(result).to.deep.equal({ output: ctx.resolve('user.ts'), updated: true });
        expect(
            typeCheck({
                'normalize.ts': normalizeModule,
                'generated.ts': await ctx.read('user.ts'),
                'assertion.ts': [
                    "import { expectTypeOf } from 'expect-type';",
                    "import type { Normalize } from './normalize.js';",
                    "import type { Schema } from './generated.js';",
                    'expectTypeOf<Normalize<Schema>>().toEqualTypeOf<Normalize<{ name: string; tags?: string[] }>>();',
                ].join('\n'),
            })
        ).to.deep.equal([]);
    });

    withTmpDir.test('resolves paths from cwd', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        const result = await geneverFile('user.json', {
            check: false,
            cwd: ctx.tmpDir.path,
            output: 'out.ts',
        });

        expect(result.output).to.equal(Path.join(ctx.tmpDir.path, 'out.ts'));
    });

    withTmpDir.test('takes no baseUri, as the input file is its own', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        const result = await geneverFile('user.json', {
            cwd: ctx.tmpDir.path,
            dryRun: true,
            // @ts-expect-error -- not an option of geneverFile
            baseUri: 'https://example.test/user.json',
        });

        expect(result.updated).to.equal(true);
    });

    withTmpDir.test('is not updated when up to date', async ctx => {
        await ctx.writeJson('user.json', userSchema);
        await geneverFile(ctx.resolve('user.json'), { check: false });

        const result = await geneverFile(ctx.resolve('user.json'), { check: false });

        expect(result.updated).to.equal(false);
    });

    withTmpDir.test('check fails when out of date', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        await expect(geneverFile(ctx.resolve('user.json'), { check: true })).to.be.rejectedWith(
            Error
        );
    });

    withTmpDir.test('checks by default, and says how to write', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        await expect(geneverFile(ctx.resolve('user.json'))).to.be.rejectedWith(
            PopulateFilesCheckError,
            'file-not-exist. Pass `check: false` to write the changes.'
        );

        await expect(ctx.read('user.ts')).to.be.rejectedWith(Error, 'ENOENT');
    });

    withTmpDir.test('checks with dryRun when check is true', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        await expect(
            geneverFile(ctx.resolve('user.json'), { check: true, dryRun: true })
        ).to.be.rejectedWith(PopulateFilesCheckError, 'file-not-exist');
    });

    withTmpDir.test('checks typedMinItems before reading the input', async ctx => {
        const error: unknown = await expect(
            geneverFile('missing.json', { check: false, cwd: ctx.tmpDir.path, typedMinItems: -1 })
        ).to.be.rejectedWith(TypeError);

        expect((error as TypeError).message).to.equal(
            'typedMinItems must be a non-negative integer, got -1'
        );
    });

    withTmpDir.test('replaces only the extension of a YAML input', async ctx => {
        // JSON is YAML too
        await ctx.writeJson('user.json.yaml', userSchema);

        const result = await geneverFile(ctx.resolve('user.json.yaml'), { dryRun: true });

        expect(result.output).to.equal(ctx.resolve('user.json.ts'));
    });

    withTmpDir.test('reads a file that starts with a byte order mark', async ctx => {
        for (const [name, text] of [
            ['json.json', '\u{FEFF}{ "type": "string", "allOf": [{ "$ref": "ref.json" }] }'],
            ['ref.json', '\u{FEFF}{ "type": "string" }'],
            ['yaml.yaml', '\u{FEFF}type: string'],
        ] as const) {
            await writeFile(ctx.resolve(name), text);
        }
        for (const input of ['json.json', 'yaml.yaml']) {
            await geneverFile(ctx.resolve(input), { check: false });
        }
    });

    withTmpDir.test('writes nothing with dryRun', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        const result = await geneverFile(ctx.resolve('user.json'), { dryRun: true });

        expect(result).to.deep.equal({ output: ctx.resolve('user.ts'), updated: true });
        await expect(ctx.read('user.ts')).to.be.rejectedWith(Error, 'ENOENT');
    });

    suite('a file genever did not write', () => {
        withTmpDir.beforeEach(async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await writeFile(ctx.resolve('user.ts'), 'export const users = [];\n');
        });

        withTmpDir.test('is not overwritten', async ctx => {
            for (const isDryRun of [false, true]) {
                await expect(
                    geneverFile(ctx.resolve('user.json'), { check: false, dryRun: isDryRun })
                ).to.be.rejectedWith(
                    PopulateFilesOwnershipError,
                    'exists but is not marked as generated'
                );
            }

            expect(await ctx.read('user.ts')).to.equal('export const users = [];\n');
        });

        withTmpDir.test('is out of date for a check', async ctx => {
            await expect(geneverFile(ctx.resolve('user.json'), { check: true })).to.be.rejectedWith(
                PopulateFilesCheckError,
                'content-changed'
            );
        });

        withTmpDir.test('is overwritten with force', async ctx => {
            await geneverFile(ctx.resolve('user.json'), { check: false, force: true });

            expect(await ctx.read('user.ts')).to.contain('export type Schema');
        });

        withTmpDir.test('is overwritten when it is empty', async ctx => {
            await writeFile(ctx.resolve('user.ts'), '\n');

            await geneverFile(ctx.resolve('user.json'), { check: false });

            expect(await ctx.read('user.ts')).to.contain('export type Schema');
        });
    });

    suite('an output that is a schema it reads', () => {
        const schema = { ...userSchema, $defs: { Id: { $ref: 'id.json' } } };
        withTmpDir.beforeEach(async ctx => {
            await ctx.writeJson('user.json', schema);
            await ctx.writeJson('id.json', { type: 'string' });
            await symlink('user.json', ctx.resolve('link.ts'));
        });

        withTmpDir.test('is refused, even with force', async ctx => {
            for (const output of ['user.json', './user.json', 'link.ts', 'id.json']) {
                await expect(
                    geneverFile('user.json', {
                        check: false,
                        cwd: ctx.tmpDir.path,
                        force: true,
                        output,
                    })
                ).to.be.rejectedWith(
                    GeneverOutputError,
                    `The output is a schema the types are generated from: ${ctx.resolve(output)}`
                );
            }

            expect(JSON.parse(await ctx.read('user.json'))).to.deep.equal(schema);
            expect(JSON.parse(await ctx.read('id.json'))).to.deep.equal({ type: 'string' });
        });
    });

    suite('openApi30', () => {
        withTmpDir.beforeEach(async ctx => {
            await Promise.all([
                ctx.writeJson('input.json', {
                    type: 'object',
                    properties: { name: { $ref: 'name.json' } },
                }),
                ctx.writeJson('name.json', { type: 'string', nullable: true }),
            ]);
        });

        withTmpDir.test('reads referenced files as OpenAPI 3.0 schemas too', async ctx => {
            await geneverFile(ctx.resolve('input.json'), { check: false, openApi30: true });

            expect(
                typeCheck({
                    'normalize.ts': normalizeModule,
                    'generated.ts': await ctx.read('input.ts'),
                    'assertion.ts': [
                        "import { expectTypeOf } from 'expect-type';",
                        "import type { Normalize } from './normalize.js';",
                        "import type { Schema } from './generated.js';",
                        'expectTypeOf<Normalize<Schema>>().toEqualTypeOf<Normalize<{ name?: string | null }>>();',
                    ].join('\n'),
                })
            ).to.deep.equal([]);
        });

        withTmpDir.test('is off by default, also for referenced files', async ctx => {
            await expect(
                geneverFile(ctx.resolve('input.json'), { check: false })
            ).to.be.rejectedWith(GeneverStrictModeError, 'Unknown keyword "nullable"');
        });
    });

    suite('signed', () => {
        withTmpDir.test('is off by default, so an edited file is overwritten', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await geneverFile(ctx.resolve('user.json'), { check: false });
            await writeFile(ctx.resolve('user.ts'), `${await ctx.read('user.ts')}// edit\n`);

            const result = await geneverFile(ctx.resolve('user.json'), { check: false });

            expect(result.updated).to.equal(true);
            expect(verify(await ctx.read('user.ts'))).to.deep.equal({ status: 'unsigned' });
        });

        withTmpDir.test('writes a signed file', async ctx => {
            await ctx.writeJson('user.json', userSchema);

            await geneverFile(ctx.resolve('user.json'), { check: false, signed: true });

            expect(verify(await ctx.read('user.ts'))).to.deep.equal({ status: 'valid' });
        });

        withTmpDir.test('refuses to overwrite an edited file', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await geneverFile(ctx.resolve('user.json'), { check: false, signed: true });
            await writeFile(ctx.resolve('user.ts'), `${await ctx.read('user.ts')}// edit\n`);

            await expect(
                geneverFile(ctx.resolve('user.json'), { check: false, signed: true })
            ).to.be.rejectedWith(PopulateFilesOwnershipError);
        });

        withTmpDir.test('overwrites an edited file with force', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await geneverFile(ctx.resolve('user.json'), { check: false, signed: true });
            await writeFile(ctx.resolve('user.ts'), `${await ctx.read('user.ts')}// edit\n`);

            await geneverFile(ctx.resolve('user.json'), {
                check: false,
                signed: true,
                force: true,
            });

            expect(verify(await ctx.read('user.ts'))).to.deep.equal({ status: 'valid' });
        });
    });
});
