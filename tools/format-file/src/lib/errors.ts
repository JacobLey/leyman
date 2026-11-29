/**
 * The formatter failed on the input, such as on a syntax error or an invalid config. Files it didn't fail on may
 * already be formatted. Ignored and unsupported files are not failures: they are left unchanged, as is everything when
 * no formatter is installed and none was asked for.
 */
export class FormatFileError extends Error {
    /**
     * Formatter that failed.
     */
    public readonly formatter: 'biome' | 'prettier';
    public constructor(formatter: 'biome' | 'prettier', options: { readonly cause: unknown }) {
        super(`${formatter === 'biome' ? 'Biome' : 'Prettier'} failed to format`, options);
        this.name = 'FormatFileError';
        this.formatter = formatter;
    }
}

/**
 * Package each formatter is installed as.
 */
const formatterPackages = {
    biome: '@biomejs/biome',
    prettier: 'prettier',
} as const;

/**
 * The formatter asked for with the `formatter` option is not installed. Only `'inherit'` falls back to no formatting:
 * a formatter asked for by name is expected to run, so its absence is a setup error rather than a reason to leave the
 * content unformatted.
 */
export class FormatterNotInstalledError extends Error {
    /**
     * Formatter that was asked for.
     */
    public readonly formatter: 'biome' | 'prettier';
    /**
     * Package to install, resolved from where `format-file` is installed.
     */
    public readonly packageName: '@biomejs/biome' | 'prettier';
    public constructor(formatter: 'biome' | 'prettier', options?: ErrorOptions) {
        const packageName = formatterPackages[formatter];
        super(
            `The ${formatter} formatter was asked for, but ${packageName} is not installed. Install it where format-file is installed, or pass formatter: 'inherit' to use whichever is.`,
            options
        );
        this.name = 'FormatterNotInstalledError';
        this.formatter = formatter;
        this.packageName = packageName;
    }
}
