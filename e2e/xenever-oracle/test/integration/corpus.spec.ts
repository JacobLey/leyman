import type { Result } from '#test/lib/outcome.js';
import { readdir } from 'node:fs/promises';
import Path from 'node:path';
import { assert, expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { loadOutcome, parseOutcome, readXml } from '#test/lib/outcome.js';
import { xmllint } from '#test/lib/xmllint.js';
import { scanInstance } from '#test/lib/xsdtests.js';

/**
 * Hand-written schemas, each in a directory of its own beside instances named `valid-*.xml` or `invalid-*.xml`.
 */
const dataRoot = Path.join(import.meta.dirname, '../../test/data');

/**
 * Instances where xmllint disagrees, and why.
 */
const expectedDisagreements: ReadonlyMap<string, string> = new Map([
    [
        'order/valid-date-whitespace.xml',
        // https://www.w3.org/TR/xmlschema-2/#dateTime: whiteSpace is fixed to collapse.
        'libxml2 does not collapse the whitespace around an xs:dateTime value',
    ],
    [
        'durations/valid-fixed-same-months.xml',
        // https://www.w3.org/TR/xmlschema11-2/#sec-vs-duration: P4800M and P400Y are both 4800 months, one
        // value, as libxml2 itself finds in an xs:unique.
        'libxml2 compares a fixed xs:duration value by its lexical form',
    ],
]);

suite('Hand-written corpus', () => {
    for (const name of ['durations', 'order']) {
        test(`xenever and xmllint both accept exactly the valid instances of ${name}`, async () => {
            const schema = `${name}/${name}.xsd`;
            const files = await readdir(Path.join(dataRoot, name));
            const instances = files
                .filter(file => file.endsWith('.xml'))
                .map(file => `${name}/${file}`)
                .toSorted((a, b) => a.localeCompare(b));
            const set = await loadOutcome(Path.join(dataRoot, schema));
            // Only shown when the assertion fails, when `set` is a `Result`
            assert(
                'elements' in set,
                `xenever could not load ${schema}: ${String((set as Result).message)}`
            );
            const lint = await xmllint(dataRoot, [schema], instances);
            expect(lint.schemaValid).to.equal(true);
            const outcomes = await Promise.all(
                instances.map(async instance => {
                    const text = await readXml(Path.join(dataRoot, instance));
                    const { outcome, message } = parseOutcome(text, set, scanInstance(text).root);
                    return {
                        expected: Path.basename(instance).startsWith('valid-')
                            ? 'valid'
                            : 'invalid',
                        xenever: outcome,
                        xmllint: lint.instances.get(instance) === true ? 'valid' : 'invalid',
                        instance,
                        message,
                    };
                })
            );
            expect(
                outcomes.filter(
                    ({ instance, expected, xenever, xmllint: lintOutcome }) =>
                        xenever !== expected ||
                        (lintOutcome === expected) === expectedDisagreements.has(instance)
                )
            ).to.deep.equal([]);
        });
    }
});
