import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

/**
 * Root of this project, from `dist-test/integration`.
 */
const projectRoot = Path.join(import.meta.dirname, '../..');

/**
 * What a source file imports or re-exports from, type-only imports included.
 *
 * @param source - the file's text
 * @returns each specifier
 */
const specifiersOf = (source: string): string[] =>
    source
        .matchAll(/^(?:export|import)\s(?:[^"';]*?\sfrom\s+)?'(?<specifier>[^']+)'/gmv)
        .map(match => match.groups!.specifier!)
        .toArray();

/**
 * Puts files or packages in one order, so two lists of them compare whatever order each was written in.
 *
 * @param names - paths or package names
 * @returns a sorted copy
 */
const sorted = (names: Iterable<string>): string[] =>
    [...names].toSorted((a, b) => a.localeCompare(b));

/**
 * Everything the script loads: its own file and each one it imports, directly or not, and the packages they import.
 *
 * @param entry - the script, from the project's root
 * @returns the files, from the project's root, and the packages' names, each sorted
 */
const closureOf = async (entry: string): Promise<{ files: string[]; packages: string[] }> => {
    const files = new Set<string>();
    const packages = new Set<string>();
    const pending = [entry];
    while (pending.length > 0) {
        const file = pending.pop()!;
        if (files.has(file)) {
            continue;
        }
        files.add(file);
        const specifiers = specifiersOf(await readFile(Path.join(projectRoot, file), 'utf8'));
        for (const specifier of specifiers) {
            if (specifier.startsWith('.')) {
                pending.push(Path.join(Path.dirname(file), specifier).replace(/\.js$/v, '.ts'));
            } else if (!specifier.startsWith('node:')) {
                // A package's name is its first segment, or its first two when scoped
                packages.add(
                    specifier
                        .split('/')
                        .slice(0, specifier.startsWith('@') ? 2 : 1)
                        .join('/')
                );
            }
        }
    }
    return { files: sorted(files), packages: sorted(packages) };
};

suite('xmllint-verdicts', () => {
    // The target is cached on its inputs alone, so a file or package the script loads that isn't among them would
    // leave stale verdicts in the cache, and one of xenever's would rerun it on every change to xenever
    test('has every file and package its script loads as an input, and nothing else', async () => {
        const nxJson = JSON.parse(
            await readFile(Path.join(projectRoot, '../../nx.json'), 'utf8')
        ) as {
            targetDefaults: Record<
                string,
                { inputs: (string | { externalDependencies?: string[]; runtime?: string })[] }
            >;
        };
        const { inputs } = nxJson.targetDefaults['xmllint-verdicts']!;
        const prefix = '{projectRoot}/';

        const loaded = await closureOf('test/xmllint-verdicts.ts');

        expect(
            sorted(
                inputs
                    .filter(input => typeof input === 'string')
                    .map(input => input.slice(prefix.length))
            )
        ).to.deep.equal(sorted(['test/suites.json', ...loaded.files]));
        expect(
            inputs.flatMap(input =>
                typeof input === 'string' ? [] : (input.externalDependencies ?? [])
            )
        ).to.deep.equal(loaded.packages);
        expect(loaded.packages).to.not.include('xenever');
    });
});
