// eslint-disable-next-line import-x/no-extraneous-dependencies -- only loaded by the build-time populate-files target, never by consumers
import type { PopulateFileParams } from 'load-populate-files';
import { readFile } from 'node:fs/promises';

/**
 * A copy of the shared test vectors, which SPEC.md points to, so a port can be checked from the package alone.
 * Copied as text, keeping the escapes that make keys such as U+FFFF readable.
 */
export default [
    {
        filePath: './test-vectors.json',
        content: await readFile(
            new URL(
                import.meta.resolve(
                    '@leyman/constant-consistent-hash-test-vectors/test-vectors.json'
                )
            ),
            'utf8'
        ),
    },
] satisfies PopulateFileParams[];
