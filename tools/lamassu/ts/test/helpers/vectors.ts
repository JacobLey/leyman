import { readdir, readFile } from 'node:fs/promises';
import { byCodeUnit } from '#internal/lib/document.js';

const data = new URL('./', import.meta.resolve('@leyman/lamassu-test-vectors/policies.json'));

const readJson = async (path: string): Promise<unknown> =>
    JSON.parse(await readFile(new URL(path, data), 'utf8')) as unknown;

const paths = await readdir(data, { recursive: true });

/**
 * The committed test vector files, parsed, by path under `data/`, in path order.
 */
export const vectorFiles: ReadonlyMap<string, unknown> = new Map(
    await Promise.all(
        paths
            .filter(path => path.endsWith('.json'))
            .toSorted(byCodeUnit)
            .map(async path => [path, await readJson(path)] as const)
    )
);

type VectorFile = Readonly<Record<string, unknown>> & { readonly specVersion: string };

const fileOf = (path: string): VectorFile => vectorFiles.get(path) as VectorFile;
const listOf = (prefix: string, field: string): unknown[] =>
    [...vectorFiles]
        .filter(([path]) => path.startsWith(prefix))
        .flatMap(([, file]) => (file as Readonly<Record<string, unknown[]>>)[field]!);

/**
 * The committed test vectors, gathered from their files: cases and scopes in file order (by policy id).
 */
export const vectors = {
    ...fileOf('policies.json'),
    ...fileOf('invalid-policies.json'),
    ...fileOf('descriptions.json'),
    cases: listOf('cases/', 'cases'),
    scopes: listOf('scopes/', 'scopes'),
} as Readonly<Record<string, unknown>> & { readonly specVersion: string };

export const readSpec = async (): Promise<string> =>
    readFile(new URL('../../SPEC.md', import.meta.url), 'utf8');
