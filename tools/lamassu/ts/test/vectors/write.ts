import { writeFile } from 'node:fs/promises';
import { SPEC_VERSION } from '#internal/lib/spec-version.js';
import { computeVectors } from '#test/vectors/vectors.js';

// Writes the test vectors: `nx run lamassu:generate-vectors`
await writeFile(
    // The source file, not the copy installed in node_modules
    new URL('../../../test-vectors/data/test-vectors.json', import.meta.url),
    `${JSON.stringify(await computeVectors(SPEC_VERSION), null, 2)}\n`
);
