export type { LoadLogEntry, MemoryWorld } from '#internal/lib/memory.js';
export { memorySources } from '#internal/lib/policy.js';
export {
    accessReport,
    checkCandidates,
    checkExactCount,
    checkImplies,
    checkNearCoversAllow,
    checkRelation,
    compareWithReference,
    LamassuCheckError,
    type RelationRow,
} from '#internal/lib/testing.js';
