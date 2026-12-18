import { SPEC_VERSION } from '#internal/lib/spec-version.js';
import { writeVectors } from '#test/vectors/output.js';
import { computeVectors } from '#test/vectors/vectors.js';

// Writes the test vectors: `nx run lamassu:generate-vectors`. The source files, not the copy installed in node_modules
await writeVectors(new URL('../../../test-vectors/data/', import.meta.url), async () =>
    computeVectors(SPEC_VERSION)
);
