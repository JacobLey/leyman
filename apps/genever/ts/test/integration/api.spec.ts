import { writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { verify } from 'generated-signature';
import { geneverFile } from 'genever';
import { beforeEach, suite } from 'mocha-chain';
import { PopulateFilesOwnershipError } from 'populate-files';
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

        const result = await geneverFile(ctx.resolve('user.json'));

        expect(result).to.deep.equal({ output: ctx.resolve('user.ts'), updated: true });
        expect(
            typeCheck({
                'normalize.ts': normalizeModule,
                'generated.ts': await ctx.read('user.ts'),
                'assertion.ts': [
                    "import { expectTypeOf } from 'expect-type';",
                    "import type { Normalize } from './normalize.js';",
                    "import type { Schema } from './generated.js';",
                    'expectTypeOf<Normalize<Schema>>().toEqualTypeOf<Normalize<{ name: string; tags?: string[]; [key: string]: unknown }>>();',
                ].join('\n'),
            })
        ).to.deep.equal([]);
    });

    withTmpDir.test('resolves paths from cwd', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        const result = await geneverFile('user.json', { cwd: ctx.tmpDir.path, output: 'out.ts' });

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
        await geneverFile(ctx.resolve('user.json'));

        const result = await geneverFile(ctx.resolve('user.json'));

        expect(result.updated).to.equal(false);
    });

    withTmpDir.test('check fails when out of date', async ctx => {
        await ctx.writeJson('user.json', userSchema);

        await expect(geneverFile(ctx.resolve('user.json'), { check: true })).to.be.rejectedWith(
            Error
        );
    });

    suite('signed', () => {
        withTmpDir.test('writes a signed file', async ctx => {
            await ctx.writeJson('user.json', userSchema);

            await geneverFile(ctx.resolve('user.json'), { signed: true });

            expect(verify(await ctx.read('user.ts'))).to.deep.equal({ status: 'valid' });
        });

        withTmpDir.test('refuses to overwrite an edited file', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await geneverFile(ctx.resolve('user.json'), { signed: true });
            await writeFile(ctx.resolve('user.ts'), `${await ctx.read('user.ts')}// edit\n`);

            await expect(
                geneverFile(ctx.resolve('user.json'), { signed: true })
            ).to.be.rejectedWith(PopulateFilesOwnershipError);
        });

        withTmpDir.test('overwrites an edited file with force', async ctx => {
            await ctx.writeJson('user.json', userSchema);
            await geneverFile(ctx.resolve('user.json'), { signed: true });
            await writeFile(ctx.resolve('user.ts'), `${await ctx.read('user.ts')}// edit\n`);

            await geneverFile(ctx.resolve('user.json'), { signed: true, force: true });

            expect(verify(await ctx.read('user.ts'))).to.deep.equal({ status: 'valid' });
        });
    });
});
