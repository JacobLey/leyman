/**
 * Base of every error the client throws.
 */
export abstract class NotesClientError extends Error {}

/**
 * The server answered with a status the spec doesn't document for the operation.
 */
export class NotesClientUnexpectedStatusError extends NotesClientError {
    public readonly operationId: string;
    public readonly status: number;
    public constructor(operationId: string, status: number) {
        super(`${operationId} answered ${status}, which the spec does not document`);
        this.name = 'NotesClientUnexpectedStatusError';
        this.operationId = operationId;
        this.status = status;
    }
}

/**
 * The server answered with a status the spec documents, but a body that isn't JSON: a proxy's own error page, say.
 */
export class NotesClientInvalidResponseError extends NotesClientError {
    public readonly operationId: string;
    public readonly status: number;
    public constructor(operationId: string, status: number, options?: ErrorOptions) {
        super(`${operationId} answered ${status} with a body that is not JSON`, options);
        this.name = 'NotesClientInvalidResponseError';
        this.operationId = operationId;
        this.status = status;
    }
}

/**
 * A path parameter that can't be sent: an empty one, `.` or `..`, which a URL drops or resolves even percent-encoded
 * (https://url.spec.whatwg.org/#double-dot-path-segment), so the request would go to another path.
 */
export class NotesClientPathParameterError extends NotesClientError {
    public readonly parameter: string;
    public readonly value: string;
    public constructor(parameter: string, value: string) {
        super(`${parameter} can not be "${value}": it goes in the URL's path`);
        this.name = 'NotesClientPathParameterError';
        this.parameter = parameter;
        this.value = value;
    }
}
