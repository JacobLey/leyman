import { readFile } from 'node:fs/promises';

export { default as vectors } from '@leyman/lamassu-test-vectors/test-vectors.json' with {
    type: 'json',
};

export const readSpec = async (): Promise<string> =>
    readFile(new URL('../../../SPEC.md', import.meta.url), 'utf8');
