import { validateXML } from 'xmllint-wasm';
import { loadXsd } from 'xenever/xsd';
import { parseOutcome } from './outcome.js';
import { randomCase } from './random-schema.js';

/**
 * A document that xenever and xmllint don't agree on, with all it takes to see why.
 */
interface Disagreement {
    readonly seed: number;
    readonly schema: string;
    readonly document: string;
    /**
     * What xenever says of it, and why.
     */
    readonly xenever: string;
    /**
     * What xmllint says of every document of the schema.
     */
    readonly xmllint: string;
}

/**
 * How many random documents are valid and invalid to xenever, and those which are not the same to xmllint.
 */
export interface RandomVerdicts {
    readonly valid: number;
    readonly invalid: number;
    readonly disagreements: readonly Disagreement[];
}

/**
 * Asks xenever and xmllint about documents for one random schema.
 *
 * @param seed - decides the schema and the documents
 * @param documentCount - how many documents to try
 * @returns what they say
 * @rejects when either doesn't support the schema, or xenever throws anything but a validation error
 */
export const compareRandom = async (
    seed: number,
    documentCount: number
): Promise<RandomVerdicts> => {
    const { schema, documents } = randomCase(seed, documentCount);
    const set = await loadXsd('schema.xsd', { bigint: true, readFile: async () => schema });
    const { rawOutput: xmllint } = await validateXML({
        schema: { fileName: 'schema.xsd', contents: schema },
        xml: documents.map((contents, index) => ({ fileName: `${index}.xml`, contents })),
    });
    const lines = new Set(xmllint.split('\n'));
    const results = documents.map((document, index) => {
        const { outcome, message = '' } = parseOutcome(document, set, {
            namespace: null,
            localName: 'root',
        });
        const isValid = outcome === 'valid';
        return {
            document,
            isValid,
            xenever: `${outcome}: ${message}`,
            // Any other outcome, such as an XML error, is one a random document should not have.
            agrees:
                lines.has(`${index}.xml validates`) === isValid &&
                (isValid || outcome === 'invalid'),
        };
    });
    const valid = results.filter(({ isValid }) => isValid).length;
    return {
        valid,
        invalid: results.length - valid,
        disagreements: results
            .filter(({ agrees }) => !agrees)
            .map(({ document, xenever }) => ({ seed, schema, document, xenever, xmllint })),
    };
};
