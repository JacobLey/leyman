import { readFile } from 'node:fs/promises';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import fileContent from '#internal/file-content.js';
import { lifecycleConfigJsonSchema } from '#internal/lib/schema.js';

suite('file-content', () => {
    test('Writes the config schema', () => {
        expect(fileContent).to.deep.equal([
            { filePath: './schema.json', content: lifecycleConfigJsonSchema },
        ]);
    });

    // Parsed rather than compared as text: the populate-files target checks the formatting, with the workspace's Biome
    // config, which a copy of the package elsewhere (such as StrykerJS's sandbox) doesn't have
    test('Is in sync', async () => {
        const written = await readFile(new URL('../../out/schema.json', import.meta.url), 'utf8');
        expect(JSON.parse(written)).to.deep.equal(lifecycleConfigJsonSchema);
    });
});
