import { readFile } from 'node:fs/promises';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import fileContent from '#internal/file-content.js';
import { lifecycleOptions, lifecycleOptionsOrConfig } from '#internal/lifecycle/schema.js';

const readOut = async (path: string): Promise<unknown> =>
    JSON.parse(await readFile(new URL(`../../out/${path}`, import.meta.url), 'utf8'));

suite('file-content', () => {
    test('Writes the options and executor schemas', () => {
        expect(fileContent).to.deep.equal([
            { filePath: './schema.json', content: lifecycleOptions },
            { filePath: './nx-executor/schema.json', content: lifecycleOptionsOrConfig },
        ]);
    });

    // Parsed rather than compared as text: the populate-files target checks the formatting, with the workspace's Biome
    // config, which a copy of the package elsewhere (such as StrykerJS's sandbox) doesn't have
    test('Is in sync', async () => {
        expect(await readOut('schema.json')).to.deep.equal(lifecycleOptions);
        expect(await readOut('nx-executor/schema.json')).to.deep.equal(lifecycleOptionsOrConfig);
    });
});
