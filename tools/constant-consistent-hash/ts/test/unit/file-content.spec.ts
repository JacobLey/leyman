import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { loadAndPopulateFiles } from 'load-populate-files';
import { suite, test } from 'mocha-chain';
import fileContent from '#internal/file-content.js';

suite('file-content', () => {
    test('Copies the test vectors as text', async () => {
        expect(fileContent).to.deep.equal([
            {
                filePath: './test-vectors.json',
                content: await readFile(
                    new URL(
                        import.meta.resolve(
                            '@leyman/constant-consistent-hash-test-vectors/test-vectors.json'
                        )
                    ),
                    'utf8'
                ),
            },
        ]);
    });

    test('Ships the test vectors as they are', async () => {
        await loadAndPopulateFiles(
            {
                filePath: './dist/file-content.js',
            },
            {
                cwd: Path.resolve(import.meta.dirname, '../..'),
                targetDir: './out',
                check: true,
                dryRun: true,
            }
        );
    });
});
