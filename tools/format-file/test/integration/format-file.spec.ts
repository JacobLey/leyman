import { readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import * as BiomeFormatter from 'format-file';
import { beforeEach, suite } from 'mocha-chain';
import formattedFixtures from './fixtures/formatted.js';

suite('format-file', () => {
    const withTmpFile = beforeEach(async () => {
        const tmpDir = await dir({ unsafeCleanup: true });
        // The style the fixtures expect, so they don't depend on the configuration of whatever directory runs them
        await writeFile(
            Path.join(tmpDir.path, 'biome.json'),
            JSON.stringify({
                formatter: { indentStyle: 'space', lineWidth: 100 },
                javascript: {
                    formatter: {
                        arrowParentheses: 'asNeeded',
                        indentWidth: 4,
                        quoteStyle: 'single',
                    },
                },
                json: { formatter: { indentWidth: 2, lineWidth: 1 } },
            }),
            'utf8'
        );
        return {
            tmpDir,
        };
    });

    withTmpFile.afterEach(async ({ tmpDir }) => {
        await tmpDir.cleanup();
    });

    withTmpFile.test('Formats files', async ({ tmpDir }) => {
        const jsonFileName = 'formatted.json';
        const tsFileName = 'formatted.ts';
        const jsFileName = 'formatted.js';
        await Promise.all([
            writeFile(Path.join(tmpDir.path, jsonFileName), formattedFixtures.json.raw, 'utf8'),
            writeFile(Path.join(tmpDir.path, tsFileName), formattedFixtures.ts.raw, 'utf8'),
            writeFile(Path.join(tmpDir.path, jsFileName), formattedFixtures.js.raw, 'utf8'),
        ]);

        await BiomeFormatter.formatFiles(
            [
                Path.join(tmpDir.path, jsonFileName),
                Path.join(tmpDir.path, tsFileName),
                Path.join(tmpDir.path, jsFileName),
            ],
            { cwd: tmpDir.path }
        );

        const [jsonFile, tsFile, jsFile] = await Promise.all([
            readFile(Path.join(tmpDir.path, jsonFileName), 'utf8'),
            readFile(Path.join(tmpDir.path, tsFileName), 'utf8'),
            readFile(Path.join(tmpDir.path, jsFileName), 'utf8'),
        ]);

        expect(jsonFile).to.equal(formattedFixtures.json.formatted);
        expect(tsFile).to.equal(formattedFixtures.ts.formatted);
        expect(jsFile).to.equal(formattedFixtures.js.formatted);
    });

    withTmpFile.test('Formats a single file', async ({ tmpDir }) => {
        const jsonFileName = 'formatted.json';
        await writeFile(Path.join(tmpDir.path, jsonFileName), formattedFixtures.json.raw, 'utf8');

        await BiomeFormatter.formatFile(Path.join(tmpDir.path, jsonFileName), {
            cwd: tmpDir.path,
        });

        const jsonFile = await readFile(Path.join(tmpDir.path, jsonFileName), 'utf8');

        expect(jsonFile).to.equal(formattedFixtures.json.formatted);
    });

    withTmpFile.test('Formats a string', async ({ tmpDir }) => {
        const formattedJson = await BiomeFormatter.formatText(formattedFixtures.json.raw, {
            ext: '.json',
            cwd: tmpDir.path,
        });
        expect(formattedJson).to.equal(formattedFixtures.json.formatted);

        const formattedJs = await BiomeFormatter.formatText(formattedFixtures.js.raw, {
            cwd: tmpDir.path,
        });
        expect(formattedJs).to.equal(formattedFixtures.js.formatted);
    });

    withTmpFile.test('Formats with a specific formatter', async ({ tmpDir }) => {
        const formattedJs = await BiomeFormatter.formatText(formattedFixtures.js.raw, {
            formatter: 'prettier',
            cwd: tmpDir.path,
        });
        expect(formattedJs).to.equal(formattedFixtures.js.prettierFormatted);
    });

    withTmpFile.test('Rejects with FormatFileError when the formatter fails', async () => {
        await expect(
            BiomeFormatter.formatText('const x = {', { formatter: 'prettier' })
        ).to.be.rejectedWith(BiomeFormatter.FormatFileError);
    });
});
