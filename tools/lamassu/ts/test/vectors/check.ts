import { isDeepStrictEqual } from 'node:util';
import { SPEC_VERSION } from '#internal/lib/spec-version.js';
import { vectorFiles as committedFiles } from '#test/helpers/vectors.js';
import { vectorFiles } from '#test/vectors/files.js';
import { computeVectors } from '#test/vectors/vectors.js';

// Checks the committed test vectors are what the cases compute: `nx run lamassu:vectors-test`. It is a target of its
// own, not a unit test, because the random cases are sampled with fast-check, whose values change between its
// versions: it holds only with the lockfile's fast-check, while the unit suites also run on the lowest fast-check the
// peer range allows (`lowest-suites`)
const computed = vectorFiles(await computeVectors(SPEC_VERSION));
const paths = new Set([...computed.keys(), ...committedFiles.keys()]);
const stale = [...paths].filter(
    path =>
        !isDeepStrictEqual(
            // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is deliberate: it drops what the written file can't hold, as generate-vectors does
            JSON.parse(JSON.stringify(computed.get(path) ?? null)),
            committedFiles.get(path) ?? null
        )
);
if (stale.length > 0) {
    throw new Error(
        `The test vectors differ from what the cases compute in ${stale.join(', ')}: regenerate them with nx run lamassu:generate-vectors`
    );
}
