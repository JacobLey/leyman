import { readFile } from 'node:fs/promises';

/**
 * The committed test vectors, parsed.
 */
export const vectors: Readonly<Record<string, unknown>> & { readonly specVersion: string } =
    JSON.parse(
        await readFile(
            new URL(import.meta.resolve('@leyman/lamassu-test-vectors/test-vectors.json')),
            'utf8'
        )
    ) as { readonly specVersion: string };

export const readSpec = async (): Promise<string> =>
    readFile(new URL('../../../SPEC.md', import.meta.url), 'utf8');
