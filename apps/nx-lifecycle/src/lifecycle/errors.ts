/**
 * A problem in the workspace's files or the lifecycle config that the user has to fix.
 * The CLI prints its message without a stack trace, so the message names the file and what to change.
 */
export class NxLifecycleError extends Error {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'NxLifecycleError';
    }
}
