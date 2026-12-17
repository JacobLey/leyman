export type { LoadLogEntry, MemoryWorld } from '#internal/lib/memory.js';
export { memorySources } from '#internal/lib/policy.js';
export {
    accessReport,
    checkBoundaryCoversAllow,
    checkCandidates,
    checkExactCount,
    checkImplies,
    checkRelation,
    compareWithReference,
    LamassuCheckError,
    type RelationRow,
} from '#internal/lib/testing.js';
