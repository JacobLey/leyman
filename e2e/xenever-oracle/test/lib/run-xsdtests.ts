import type { Outcome } from './outcome.js';
import type { XmllintResult } from './xmllint.js';
import type { OutsideReason, SchemaCase, Validity } from './xsdtests.js';
import { availableParallelism } from 'node:os';
import Path from 'node:path';
import { loadOutcome, parseOutcome, readXml } from './outcome.js';
import { pool } from './pool.js';
import { readVerdicts, verdictOn } from './verdicts.js';
import { readXsdTests, scanInstance, scanSchema } from './xsdtests.js';

/**
 * One schema or instance test, run.
 */
export interface TestResult {
    /**
     * `<testSet name>/<testGroup name>` for a schema test, followed by `/<instanceTest name>` for an instance test.
     */
    readonly id: string;
    /**
     * Whether it is a schema or instance test.
     */
    readonly kind: 'instance' | 'schema';
    /**
     * Outcome the suite expects.
     */
    readonly expected: Validity;
    /**
     * Constructs outside xenever's subset that reading it independently found, empty when inside.
     */
    readonly outside: readonly OutsideReason[];
    /**
     * What xenever did.
     */
    readonly xenever: Outcome;
    /**
     * The message of the error xenever threw, if any.
     */
    readonly message?: string | undefined;
    /**
     * What xmllint said, `null` when it isn't compared (outside the subset).
     */
    readonly xmllint: Validity | null;
    /**
     * What xmllint printed about it, for a failure message.
     */
    readonly xmllintOutput?: string | undefined;
}

/**
 * Runs one test group: the schema, then each instance when xenever loaded it.
 *
 * @param root - root of the suite
 * @param schemaCase - the group
 * @param verdicts - what xmllint says of each group it is compared on
 * @returns a result per test
 */
const runCase = async (
    root: string,
    schemaCase: SchemaCase,
    verdicts: ReadonlyMap<string, XmllintResult>
): Promise<TestResult[]> => {
    const scan = await scanSchema(root, schemaCase.documents);
    const outside = [...scan.outside].toSorted((a, b) => a.localeCompare(b));
    if (outside.includes('multiple schema documents')) {
        // `loadXsd` takes one entry document, so there is nothing to run.
        return [
            {
                expected: schemaCase.expected,
                id: schemaCase.id,
                kind: 'schema',
                xenever: 'unsupported',
                xmllint: null,
                outside,
            },
        ];
    }
    const loaded = await loadOutcome(Path.join(root, schemaCase.documents[0]!));
    const instances = await Promise.all(
        schemaCase.instances.map(async instance => {
            let text: string | null = null;
            try {
                text = await readXml(Path.join(root, instance.document));
            } catch {
                // Bytes no decoder reads: an XML error, as for any XML processor.
            }
            return { instance, text, scan: text === null ? null : scanInstance(text) };
        })
    );
    const isCompared = outside.length === 0;
    const lint = isCompared
        ? verdictOn(
              verdicts,
              schemaCase.id,
              schemaCase.instances.map(({ document }) => document)
          )
        : null;
    let schemaLint: Validity | null = null;
    if (lint) {
        schemaLint = lint.schemaValid ? 'valid' : 'invalid';
    }
    const results: TestResult[] = [
        {
            expected: schemaCase.expected,
            id: schemaCase.id,
            kind: 'schema',
            ...('elements' in loaded
                ? { xenever: 'valid' as const }
                : { xenever: loaded.outcome, message: loaded.message }),
            xmllint: schemaLint,
            xmllintOutput: lint?.output,
            outside,
        },
    ];
    if ('outcome' in loaded) {
        return results;
    }
    for (const { instance, text, scan: instanceScan } of instances) {
        const instanceOutside = [...(instanceScan?.outside ?? [])].toSorted((a, b) =>
            a.localeCompare(b)
        );
        const parsed =
            text === null
                ? { outcome: 'xml' as const, message: 'Not decodable' }
                : parseOutcome(text, loaded, instanceScan?.root ?? null);
        let instanceLint: Validity | null = null;
        if (lint && instanceOutside.length === 0) {
            instanceLint = lint.instances.get(instance.document) === true ? 'valid' : 'invalid';
        }
        results.push({
            expected: instance.expected,
            id: instance.id,
            kind: 'instance',
            outside: [...outside, ...instanceOutside],
            xenever: parsed.outcome,
            message: parsed.message,
            xmllint: instanceLint,
            xmllintOutput: lint?.output
                .split('\n')
                .filter(line => line.startsWith(instance.document))
                .join('\n'),
        });
    }
    return results;
};

/**
 * Runs every test of the W3C XML Schema test suite that applies to XSD 1.0 through xenever, with the verdicts
 * the `xmllint-verdicts` target left.
 *
 * @param root - root of the suite
 * @returns a result per schema and instance test
 */
export const runXsdTests = async (root: string): Promise<TestResult[]> => {
    const [cases, verdicts] = await Promise.all([readXsdTests(root), readVerdicts()]);
    const results = await pool(cases, availableParallelism(), async schemaCase =>
        runCase(root, schemaCase, verdicts)
    );
    return results.flat();
};
