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

/**
 * Files are out of date, and `check` is on.
 */
export class NxLifecycleCheckError extends NxLifecycleError {
    /**
     * The message without how to update the files, which the command says in its own words.
     */
    public readonly summary: string;

    /**
     * @param files - paths of every file that is out of date
     * @param howToUpdate - last line of the message, for whoever runs the executor
     */
    public constructor(files: readonly string[], howToUpdate: string) {
        const summary = [
            'These files are out of date with the lifecycle config:',
            ...files.map(file => `  ${file}`),
        ].join('\n');
        super(`${summary}\n${howToUpdate}`);
        this.name = 'NxLifecycleCheckError';
        this.summary = summary;
    }
}

/**
 * What to do about a `package.json` script with the name of a stage or hook, which Nx runs instead.
 */
export const replacedByScriptRemedy =
    'Rename the script and bind it to a hook, or keep Nx from making it a target, by listing only the others in nx.includedScripts of the package.json';

/**
 * Why a bound target doesn't run in its hook in a project without a `project.json`.
 *
 * @param targetName - bound target the project has
 * @param hookName - hook it is bound to
 * @returns error message, without the project
 */
export const noProjectJsonMessage = (targetName: string, hookName: string): string =>
    `${targetName} is bound to ${hookName}, but nx-lifecycle only adds lifecycle targets to projects with a project.json. Add one`;
