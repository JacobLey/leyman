import { writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { formatText } from 'format-file';
import { verify } from 'generated-signature';
import { beforeEach, suite } from 'mocha-chain';
import { PopulateFilesCheckError, PopulateFilesOwnershipError } from 'populate-files';
import { XeneverLoadError } from 'xenever';
import { generate, loadXsd, xeneverFile } from 'xenever/xsd';
import { createTmpDir } from './lib/fixtures.js';

suite('xeneverFile', () => {
    const withTmpDir = beforeEach(createTmpDir);
    withTmpDir.afterEach(async ctx => {
        await ctx.tmpDir.cleanup();
    });

    withTmpDir.test('writes the formatted output of generate next to the XSD', async ctx => {
        const result = await xeneverFile(ctx.resolve('main.xsd'), { check: false });

        expect(result).to.deep.equal({ output: ctx.resolve('main.ts'), updated: true });
        expect(await ctx.read('main.ts')).to.equal(
            await formatText(generate(await loadXsd(ctx.resolve('main.xsd'))).text, { ext: '.ts' })
        );
    });

    withTmpDir.test('resolves paths from cwd', async ctx => {
        const result = await xeneverFile('main.xsd', {
            check: false,
            cwd: ctx.tmpDir.path,
            output: 'out/x.ts',
        });

        expect(result.output).to.equal(Path.join(ctx.tmpDir.path, 'out/x.ts'));
    });

    withTmpDir.test('appends .ts to an input without the .xsd extension', async ctx => {
        await ctx.write('schema', await ctx.read('main.xsd'));

        const result = await xeneverFile('schema', { check: false, cwd: ctx.tmpDir.path });

        expect(result.output).to.equal(ctx.resolve('schema.ts'));
    });

    withTmpDir.test('replaces only the extension of the input with .ts', async ctx => {
        await ctx.write('schemas.xsd/main.xsd', await ctx.read('main.xsd'));
        await ctx.write('schemas.xsd/common.xsd', await ctx.read('common.xsd'));

        const result = await xeneverFile('schemas.xsd/main.xsd', {
            check: false,
            cwd: ctx.tmpDir.path,
        });

        expect(result.output).to.equal(ctx.resolve('schemas.xsd/main.ts'));
    });

    withTmpDir.test('passes unsafeIgnoreDerivedTypes to the loader', async ctx => {
        await ctx.write(
            'derived.xsd',
            `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:element name="shape" type="Shape"/>
  <xs:complexType name="Shape"/>
  <xs:complexType name="Circle"><xs:complexContent><xs:extension base="Shape"/></xs:complexContent></xs:complexType>
</xs:schema>
`
        );
        const options = { unsafeIgnoreDerivedTypes: true } as const;

        await xeneverFile(ctx.resolve('derived.xsd'), { check: false });
        expect(await ctx.read('derived.ts')).to.equal(
            await formatText(generate(await loadXsd(ctx.resolve('derived.xsd'))).text, {
                ext: '.ts',
            })
        );
        await xeneverFile(ctx.resolve('derived.xsd'), { ...options, check: false });

        const ignoring = generate(await loadXsd(ctx.resolve('derived.xsd'), options)).text;
        expect(ignoring).not.to.equal(generate(await loadXsd(ctx.resolve('derived.xsd'))).text);
        expect(await ctx.read('derived.ts')).to.equal(await formatText(ignoring, { ext: '.ts' }));
    });

    withTmpDir.test('passes bigint and ordered to the loader', async ctx => {
        const options = { bigint: true, ordered: ['order'] } as const;

        await xeneverFile(ctx.resolve('main.xsd'), { ...options, check: false });

        expect(await ctx.read('main.ts')).to.equal(
            await formatText(generate(await loadXsd(ctx.resolve('main.xsd'), options)).text, {
                ext: '.ts',
            })
        );
    });

    withTmpDir.test('resolves catalog paths from cwd', async ctx => {
        await ctx.edit('main.xsd', 'common.xsd', 'urn:common');
        await ctx.write('schemas/common.xsd', await ctx.read('common.xsd'));

        const result = await xeneverFile('main.xsd', {
            check: false,
            cwd: ctx.tmpDir.path,
            catalog: { 'urn:common': 'schemas/common.xsd' },
        });

        expect(result.updated).to.equal(true);
    });

    withTmpDir.test('fails on a remote location without a catalog entry', async ctx => {
        await ctx.edit('main.xsd', 'common.xsd', 'https://example.test/common.xsd');

        await expect(xeneverFile(ctx.resolve('main.xsd'), { check: false })).to.be.rejectedWith(
            XeneverLoadError
        );
    });

    withTmpDir.test('is not updated when up to date', async ctx => {
        await xeneverFile(ctx.resolve('main.xsd'), { check: false });

        expect(await xeneverFile(ctx.resolve('main.xsd'), { check: false })).to.have.property(
            'updated',
            false
        );
    });

    withTmpDir.test('check fails when out of date', async ctx => {
        await expect(xeneverFile(ctx.resolve('main.xsd'), { check: true })).to.be.rejectedWith(
            PopulateFilesCheckError
        );
    });

    withTmpDir.test('checks by default, and says how to write', async ctx => {
        await expect(xeneverFile(ctx.resolve('main.xsd'))).to.be.rejectedWith(
            PopulateFilesCheckError,
            'file-not-exist. Pass `check: false` to write the changes.'
        );

        await expect(ctx.read('main.ts')).to.be.rejectedWith(Error);
    });

    withTmpDir.test('dryRun with check fails when out of date', async ctx => {
        await expect(
            xeneverFile(ctx.resolve('main.xsd'), { check: true, dryRun: true })
        ).to.be.rejectedWith(PopulateFilesCheckError, 'file-not-exist');
    });

    withTmpDir.test('dryRun does not write', async ctx => {
        const result = await xeneverFile(ctx.resolve('main.xsd'), { dryRun: true });

        expect(result.updated).to.equal(true);
        await expect(ctx.read('main.ts')).to.be.rejectedWith(Error);
    });

    suite('signed', () => {
        withTmpDir.test('writes a signed file', async ctx => {
            await xeneverFile(ctx.resolve('main.xsd'), { check: false, signed: true });

            expect(verify(await ctx.read('main.ts'))).to.deep.equal({ status: 'valid' });
        });

        withTmpDir.test('refuses to overwrite an edited file', async ctx => {
            await xeneverFile(ctx.resolve('main.xsd'), { check: false, signed: true });
            await writeFile(ctx.resolve('main.ts'), `${await ctx.read('main.ts')}// edit\n`);

            await expect(
                xeneverFile(ctx.resolve('main.xsd'), { check: false, signed: true })
            ).to.be.rejectedWith(PopulateFilesOwnershipError);
        });

        withTmpDir.test('overwrites an edited file with force', async ctx => {
            await writeFile(ctx.resolve('main.ts'), 'handwritten\n');

            await xeneverFile(ctx.resolve('main.xsd'), { check: false, signed: true, force: true });

            expect(verify(await ctx.read('main.ts'))).to.deep.equal({ status: 'valid' });
        });
    });
});
