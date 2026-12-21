import type { XmllintResult } from './xmllint.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';

/**
 * Where the `xmllint-verdicts` target leaves its verdicts, from `dist-test/lib`.
 */
const verdictsPath = Path.join(import.meta.dirname, '../../.verdicts/xsdtests.json');

/**
 * What to do about a verdict that isn't there.
 */
const advice = 'run `nx run @leyman/e2e-xenever-oracle:xmllint-verdicts`';

/**
 * An `XmllintResult` as the file holds it.
 */
interface StoredVerdict {
    readonly schemaValid: boolean;
    readonly instances: Readonly<Record<string, boolean>>;
    readonly output: string;
}

/**
 * Writes xmllint's verdicts, in the order given, so the same verdicts are always the same bytes.
 *
 * @param verdicts - what xmllint says of each test group, by the group's id
 * @rejects {Error} when two groups have the same id
 */
export const writeVerdicts = async (
    verdicts: readonly (readonly [id: string, verdict: XmllintResult])[]
): Promise<void> => {
    const stored = new Map<string, StoredVerdict>();
    for (const [id, { schemaValid, instances, output }] of verdicts) {
        if (stored.has(id)) {
            throw new Error(`Two test groups are named ${id}`);
        }
        stored.set(id, { schemaValid, output, instances: Object.fromEntries(instances) });
    }
    await mkdir(Path.dirname(verdictsPath), { recursive: true });
    await writeFile(verdictsPath, `${JSON.stringify(Object.fromEntries(stored), null, 2)}\n`);
};

/**
 * Reads the verdicts `writeVerdicts` wrote.
 *
 * @returns what xmllint says of each test group, by the group's id
 * @rejects {Error} when there is no file
 */
export const readVerdicts = async (): Promise<ReadonlyMap<string, XmllintResult>> => {
    let text: string;
    try {
        text = await readFile(verdictsPath, 'utf8');
    } catch (error) {
        throw new Error(`Can't read xmllint's verdicts: ${advice}`, { cause: error });
    }
    const stored = JSON.parse(text) as Readonly<Record<string, StoredVerdict>>;
    return new Map(
        Object.entries(stored).map(([id, verdict]) => [
            id,
            { ...verdict, instances: new Map(Object.entries(verdict.instances)) },
        ])
    );
};

/**
 * The verdict on one test group, which must cover all of it: a test without a verdict would otherwise pass
 * for one xmllint finds invalid, or for one that isn't compared.
 *
 * @param verdicts - every verdict
 * @param id - the group's id
 * @param instances - paths of the group's instances
 * @returns what xmllint says of the group
 * @throws {Error} when there is no verdict on the group, or on one of its instances
 */
export const verdictOn = (
    verdicts: ReadonlyMap<string, XmllintResult>,
    id: string,
    instances: readonly string[]
): XmllintResult => {
    const verdict = verdicts.get(id);
    if (!verdict) {
        throw new Error(`No xmllint verdict on ${id}: ${advice}`);
    }
    const missing = instances.find(instance => !verdict.instances.has(instance));
    if (missing !== undefined) {
        throw new Error(`No xmllint verdict on ${missing} of ${id}: ${advice}`);
    }
    return verdict;
};
