import Path from 'node:path';
import { expect } from '@leyman/expect';
import { loadAndPopulateFiles } from 'load-populate-files';
import { suite, test } from 'mocha-chain';
import fileContent from '#internal/file-content.js';
import { policySchema } from '#internal/policy-schema.js';

suite('file-content', () => {
    test('Writes the policy JSON Schema', () => {
        expect(fileContent).to.deep.equal([
            { filePath: './policy.schema.json', content: policySchema.toJSON() },
        ]);
    });

    test('Ships the JSON Schema as it is', async () => {
        await loadAndPopulateFiles(
            { filePath: './dist/file-content.js' },
            {
                cwd: Path.resolve(import.meta.dirname, '../..'),
                targetDir: './out',
                check: true,
                dryRun: true,
            }
        );
    });
});
