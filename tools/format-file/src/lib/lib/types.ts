import type { FormatFileError, FormatterNotInstalledError } from '#lib';

export type Formatters = 'biome' | 'inherit' | 'prettier';
export interface FileFormatterOptions {
    /**
     * Directory the formatter's config is found from (upwards), where Biome runs, and which relative paths resolve from.
     * Defaults to `process.cwd()`.
     */
    cwd?: string | undefined;
    /**
     * Formatter to use.
     * Defaults to `inherit`, the most preferred installed formatter: one with a config file, then Biome before Prettier.
     * When none is installed, `inherit` leaves the content unchanged, while a formatter named here that isn't installed
     * rejects with a {@link FormatterNotInstalledError}.
     */
    formatter?: Formatters | null | undefined;
    /**
     * Unsafe: try the next formatter whenever one fails, and resolve even if they all fail.
     *
     * A formatter can write some files before it fails on another, and the next formatter then reformats them all in
     * its own style. Biome also fails on files it ignores or doesn't support, so they reach Prettier. A `formatter`
     * that isn't installed leaves the content unchanged rather than rejecting.
     */
    unsafeFallback?: boolean | undefined;
}

/**
 * Format files in place, relative paths resolve from `cwd` (default `process.cwd()`).
 *
 * Only the most preferred formatter runs. Files it ignores or doesn't support, missing files, and every file when no
 * formatter is installed (and none was named) are left unchanged without an error. If it fails, such as on a syntax error or an invalid
 * config, it rejects with a {@link FormatFileError}, and the files it formatted before failing stay formatted.
 *
 * @rejects {FormatFileError} if the formatter fails
 * @rejects {FormatterNotInstalledError} if the `formatter` named isn't installed
 */
export type FilesFormatter = (
    files: readonly string[],
    options?: FileFormatterOptions
) => Promise<void>;
/**
 * Format a file in place, like {@link FilesFormatter}.
 *
 * @rejects {FormatFileError} if the formatter fails
 * @rejects {FormatterNotInstalledError} if the `formatter` named isn't installed
 */
export type FileFormatter = (file: string, options?: FileFormatterOptions) => Promise<void>;

export interface TextFormatterOptions extends FileFormatterOptions {
    /**
     * Extension of file type.
     * Defaults to `.js`.
     */
    ext?: '.json' | '.jsonc' | `.${'' | 'c' | 'm'}${'js' | 'ts'}${'' | 'x'}`;
    /**
     * Name of the file the text is for, without its directory, for a file that is formatted by its whole name: Biome
     * writes every array in a `package.json` on several lines. Takes the place of `ext`.
     */
    fileName?: string | undefined;
}
/**
 * Format text as if it were a file in `cwd` (default `process.cwd()`), so the project's configuration applies. Only by
 * its extension, or its `fileName`: settings matched by directory, such as Biome's `overrides` and `files.includes`,
 * don't apply, so the result depends only on the text, the name and the configuration. Biome applies its ignore
 * settings to text only when a file exists at the path, so formatting text as its real destination would change the
 * result once the file is written. Returns the text unchanged if no formatter is installed and none was named.
 *
 * @rejects {FormatFileError} if the formatter fails, such as on a syntax error or an invalid config
 * @rejects {FormatterNotInstalledError} if the `formatter` named isn't installed
 */
export type TextFormatter = (text: string, options?: TextFormatterOptions) => Promise<string>;

/**
 * 0 = not usable
 * 1 = usable, but not configured
 * 2 = usable and configured
 */
export type CanUseFormatter = 0 | 1 | 2;

/**
 * How a formatter treats a file passed to it that it doesn't format: one it ignores or doesn't support, or a missing one.
 */
export interface FormatterFilesOptions {
    /**
     * Leave such files unchanged without an error. Otherwise reject as the formatter's CLI exits with an error.
     */
    readonly skipUnmatched: boolean;
    /**
     * Absolute working directory: where the formatter finds its config, and relative paths resolve from.
     */
    readonly cwd: string;
}
