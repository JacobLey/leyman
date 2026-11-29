// What `snapshotSchema()` rejects with when the file is stale, so callers can catch it without depending on populate-files
export { PopulateFilesCheckError } from 'populate-files';
export {
    PgDollySchemaEmptyError,
    PgDollySchemaError,
    PgDollySchemaMigrateError,
} from './lib/errors.js';
export { type SnapshotSchemaOptions, snapshotSchema } from './lib/snapshot-schema.js';
