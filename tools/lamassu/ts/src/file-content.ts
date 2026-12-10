// eslint-disable-next-line import-x/no-extraneous-dependencies -- only loaded by the build-time populate-files target, never by consumers
import type { PopulateFileParams } from 'load-populate-files';
import { policySchema } from '#internal/policy-schema.js';

/**
 * The policy document's JSON Schema, published as `lamassu/policy.schema.json` so a spec file can be checked (and a
 * port can generate its types) without the TypeScript package.
 */
export default [
    {
        filePath: './policy.schema.json',
        content: policySchema.toJSON(),
    },
] satisfies PopulateFileParams[];
