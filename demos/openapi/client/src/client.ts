export type {
    ApiError,
    NewNote,
    Note,
    NoteList,
    Operations,
    Paths,
} from '@leyman/demo-openapi-spec/notes.openapi.yaml';
export { type CallOptions, NotesClient, type NotesClientOptions } from './lib/client.js';
export {
    NotesClientError,
    NotesClientInvalidResponseError,
    NotesClientPathParameterError,
    NotesClientUnexpectedStatusError,
} from './lib/errors.js';
export type { OperationId, OperationInput, OperationResult } from './lib/types.js';
