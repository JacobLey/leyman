/**
 * The message: which `main` was called, on which class, and the two ways to fix it.
 *
 * @param isInstance - whether the instance `main` was called, rather than the static one
 * @param className - name of the class, empty for an anonymous class
 * @returns error message
 */
const formatMessage = (isInstance: boolean, className: string): string => {
    const name = className || 'the anonymous EntryScript subclass';
    const exported = isInstance ? className : `new ${className}()`;
    const fix = className ? `: \`export default ${exported};\`` : '';
    return isInstance
        ? `main() is not implemented on the instance of ${name}. Implement main(argv), or, if it ` +
              `implements the static main(argv), export the class itself as the default${fix}`
        : `The static main() is not implemented on ${name}. Implement static main(argv), or, if it ` +
              `implements main(argv) on its instances, export an instance as the default${fix}`;
};

/**
 * Error thrown when the called "main" method has not actually been implemented.
 */
export class MainNotImplementedError extends Error {
    public override readonly name = 'MainNotImplementedError';

    /**
     * @param isInstance - whether the instance `main` was called, rather than the static one
     * @param options - the error's `cause`, and the class
     * @param options.className - name of the class whose `main` was called
     */
    public constructor(isInstance: boolean, options?: ErrorOptions & { className?: string }) {
        super(formatMessage(isInstance, options?.className ?? ''), options);
    }
}
