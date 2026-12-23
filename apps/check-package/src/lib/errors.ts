/**
 * Base class of every error `checkPackage` throws, for a single `instanceof` check.
 * A problem with the package itself is never thrown: it is in the result's `problems`.
 */
export abstract class CheckPackageError extends Error {}

/**
 * The package directory isn't a package: it doesn't exist, or its `package.json` is missing or isn't a JSON object.
 */
export class CheckPackageDirectoryError extends CheckPackageError {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'CheckPackageDirectoryError';
    }
}

/**
 * The workspace root, or the package manager to pack with, can't be found or doesn't fit.
 */
export class CheckPackageRootError extends CheckPackageError {
    public constructor(message: string) {
        super(message);
        this.name = 'CheckPackageRootError';
    }
}

/**
 * The package publishes declarations, but no `tsc` is installed to check them, or it can't be run
 * (it isn't at the path given, prints no version, or fails without reporting errors).
 */
export class CheckPackageTscError extends CheckPackageError {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'CheckPackageTscError';
    }
}

/**
 * The package manager can't pack the package: it isn't installed, or its `pack` fails (as when a
 * `prepack` script exits with an error) or writes no tarball.
 */
export class CheckPackagePackError extends CheckPackageError {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'CheckPackagePackError';
    }
}

/**
 * The file of accepted problems (`--accept`) can't be read, or doesn't give each problem and a reason.
 */
export class CheckPackageAcceptError extends CheckPackageError {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'CheckPackageAcceptError';
    }
}
