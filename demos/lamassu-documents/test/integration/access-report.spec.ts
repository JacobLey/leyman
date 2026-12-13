import { readFile } from 'node:fs/promises';
import { documentsPolicy } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { accessReport } from 'lamassu/testing';
import { suite } from 'mocha-chain';
import { withDatabase } from '#test/helpers/database.js';
import { principals } from '#test/helpers/principals.js';
import { documentRows, NOW } from '#test/helpers/seed.js';

/**
 * Writes a Markdown table's rows without the padding a formatter adds, so two tables compare by their cells.
 *
 * @param markdown - text holding a table
 * @returns the text with each run of spaces, and each run of dashes in a separator row, made one
 */
const unpadded = (markdown: string): string =>
    markdown.replaceAll(/ {2,}/gv, ' ').replaceAll(/-{3,}/gv, '---');

suite('Access report', () => {
    const withData = withDatabase();

    withData.test("Is the README's table of who can see what", async ({ modules }) => {
        const report = await accessReport({
            policy: documentsPolicy,
            gateOptions: { now: NOW, audit: () => {}, sources: modules.pg.sources },
            principals: Object.fromEntries(
                principals.map(({ label, principal }) => [label, principal])
            ),
            resource: 'document',
            views: ['envelope'],
            rows: documentRows,
        });

        const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
        expect(unpadded(readme), `The README's table should be:\n\n${report}\n`).to.include(
            unpadded(report)
        );
    });
});
