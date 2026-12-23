/**
 * Base of the errors that barrelify throws.
 */
export abstract class BarrelifyError extends Error {}

/**
 * With `check`, barrel files are out of date. When `check` wasn't passed, and is only the default, the message says how
 * to write them.
 */
export class BarrelifyCheckError extends BarrelifyError {
    /**
     * Absolute paths of the barrel files that are out of date, sorted by UTF-16 code unit.
     */
    public readonly files: readonly string[];

    /**
     * @param files - every barrel file that is out of date
     * @param options - how the check came about
     * @param options.isDefaultCheck - whether nobody asked for the check, so the message says how to write instead
     */
    public constructor(
        files: readonly string[],
        { isDefaultCheck }: { readonly isDefaultCheck: boolean }
    ) {
        const message = `Barrel files are out of date: ${files.join(', ')}`;
        super(isDefaultCheck ? `${message}. Pass \`check: false\` to write them.` : message);
        this.name = 'BarrelifyCheckError';
        this.files = files;
    }
}

/**
 * There is no barrel, so there is nothing to check or write.
 */
export class BarrelifyNoBarrelsError extends BarrelifyError {
    /**
     * Absolute path of the directory that was searched.
     */
    public readonly cwd: string;

    /**
     * @param cwd - directory that was searched
     */
    public constructor(cwd: string) {
        super(
            `No barrel files in ${cwd}. Pass \`unsafeAllowNone: true\` to accept a directory without any.`
        );
        this.name = 'BarrelifyNoBarrelsError';
        this.cwd = cwd;
    }
}
