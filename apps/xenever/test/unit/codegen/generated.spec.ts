import { copyFile, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { formatText } from 'format-file';
import { before, suite, test } from 'mocha-chain';
import { generate, loadXsd } from 'xenever/xsd';
import { codegenFixtures } from './fixtures.js';

/**
 * Reads a file, if it exists.
 *
 * @param path - path of the file
 * @returns its text, or `null` when there is none
 */
const readIfExists = async (path: string): Promise<string | null> => {
    try {
        return await readFile(path, 'utf8');
    } catch {
        return null;
    }
};

/**
 * Whether the tests run under mutation testing, whose mutants all share one copy of the package: a mutant's
 * output written there would be what the next mutant's output is compared with. StrykerJS sets
 * `STRYKER_MUTATOR_WORKER` in each worker (@stryker-mutator/core, dist/src/child-proxy/child-process-proxy.js).
 */
// eslint-disable-next-line n/no-process-env -- StrykerJS marks its workers only in the environment
const isMutationTesting = process.env.STRYKER_MUTATOR_WORKER !== undefined;

/**
 * Writes a file's new text, unless it already has it, so an up-to-date file is never written, or the tests run
 * under mutation testing.
 *
 * @param path - path of the file
 * @param committed - its current text, or `null` when there is none
 * @param text - the text it should have
 */
const refresh = async (path: string, committed: string | null, text: string): Promise<void> => {
    if (committed !== text && !isMutationTesting) {
        await writeFile(path, text);
    }
};

suite('Generated fixtures', () => {
    // Formatted with the Biome config the workspace extends, from a directory of its own, so the text is the
    // same wherever the package is tested from, such as a mutation-testing sandbox outside the workspace.
    const withFormatter = before(async () => {
        const directory = await dir({ unsafeCleanup: true });
        await copyFile(
            fileURLToPath(import.meta.resolve('@leyman/configs/biome.base.json')),
            Path.join(directory.path, 'biome.json')
        );
        return { directory };
    });

    withFormatter.after(async ({ directory }) => {
        await directory.cleanup();
    });

    for (const { name, xsd, options } of codegenFixtures) {
        // The committed output is what the test type check reads, so a stale one would check the wrong code. A
        // test that finds it stale rewrites it and fails: rerun the tests to check the new output.
        withFormatter.test(`test/generated/${name}.ts is up to date`, async ({ directory }) => {
            const path = `test/generated/${name}.ts`;
            const generated = await formatText(generate(await loadXsd(xsd, options)).text, {
                ext: '.ts',
                cwd: directory.path,
                formatter: 'biome',
            });
            const committed = await readIfExists(path);
            await refresh(path, committed, generated);
            expect(committed, `${path} was stale, and is rewritten`).to.equal(generated);
        });
    }

    test('Generates the same text every time', async () => {
        const [fixture] = codegenFixtures;
        const texts = await Promise.all(
            [1, 2].map(async () => generate(await loadXsd(fixture!.xsd, fixture!.options)).text)
        );
        expect(texts[0]).to.equal(texts[1]);
    });
});
