/**
 * The config module can't be used: it doesn't exist, has no default export, or its default export is not
 * populate-files input.
 *
 * An error the module throws while loading, or from a module it imports, is not wrapped: it is the module's own.
 */
export class LoadPopulateFilesError extends Error {
    /**
     * Absolute path of the config module.
     */
    public readonly filePath: string;

    /**
     * @param message - description of the problem
     * @param options - the error's `cause`, and the config module
     * @param options.filePath - absolute path of the config module
     */
    public constructor(message: string, options: ErrorOptions & { filePath: string }) {
        super(message, options);
        this.name = 'LoadPopulateFilesError';
        this.filePath = options.filePath;
    }
}
