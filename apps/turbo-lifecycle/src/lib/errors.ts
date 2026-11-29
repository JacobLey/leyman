/**
 * A problem in the workspace's files that the user has to fix.
 * The CLI prints its message without a stack trace, so the message names the file and what to change.
 */
export class TurboLifecycleError extends Error {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'TurboLifecycleError';
    }
}
