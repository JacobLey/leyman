import type {
    CanUseFormatter,
    FileFormatter,
    FileFormatterOptions,
    FilesFormatter,
    FormatterFilesOptions,
    TextFormatter,
    TextFormatterOptions,
} from '#types';
import type { Biome } from './biome.js';
import type { Prettier } from './prettier.js';
import Path from 'node:path';
import { FormatFileError, FormatterNotInstalledError } from './errors.js';

interface NamedFormatter {
    name: 'biome' | 'prettier';
    formatFiles: (files: readonly string[], options: FormatterFilesOptions) => Promise<void>;
    formatText: (text: string, filePath: string, cwd: string) => Promise<string>;
}

/**
 * Whether a file is Markdown. Unless a project opts in with `markdown.parser.frontmatter`, Biome formats YAML frontmatter
 * as a heading, so only Prettier formats Markdown.
 *
 * @param filePath - file to check, by its extension
 * @returns true if Markdown
 */
const isMarkdown = (filePath: string): boolean => /\.(?:markdown|md)$/iv.test(filePath);

/**
 * Formatters that may format Markdown.
 *
 * @param formatters - formatters to choose from
 * @returns formatters other than Biome
 */
const markdownFormatters = (formatters: readonly NamedFormatter[]): readonly NamedFormatter[] =>
    formatters.filter(({ name }) => name !== 'biome');

/**
 * Format files with the most preferred formatter. Files it ignores, doesn't support or can't find are left unchanged.
 * Without files or formatters, nothing runs.
 *
 * @param files - files to format
 * @param formatters - formatters, most preferred first
 * @param cwd - working directory
 * @rejects {FormatFileError} if the formatter fails
 */
const formatWithPreferred = async (
    files: readonly string[],
    formatters: readonly NamedFormatter[],
    cwd: string
): Promise<void> => {
    const [preferred] = formatters;
    if (!preferred || files.length === 0) {
        return;
    }
    try {
        await preferred.formatFiles(files, { skipUnmatched: true, cwd });
    } catch (error) {
        throw new FormatFileError(preferred.name, { cause: error });
    }
};

/**
 * Format files with the first formatter that succeeds, for `unsafeFallback`. Without files, no formatter runs.
 *
 * @param files - files to format
 * @param formatters - formatters to try in order
 * @param cwd - working directory
 */
const tryFormatFiles = async (
    files: readonly string[],
    formatters: readonly NamedFormatter[],
    cwd: string
): Promise<void> => {
    if (files.length === 0) {
        return;
    }
    for (const { formatFiles } of formatters) {
        try {
            // A formatter that fails on an ignored or unsupported file passes it on to the next
            await formatFiles(files, { skipUnmatched: false, cwd });
            return;
        } catch {
            // This formatter failed: try the next
        }
    }
};

/**
 * Core formatting logic, choosing between available formatters.
 */
export class Formatter {
    readonly #biome: Biome;
    readonly #prettier: Prettier;

    /**
     * Formatter availability is determined once per working directory and reused,
     * as installation/configuration is not expected to change during the process.
     * Keyed by absolute directory, since each finds its own config.
     */
    readonly #usability = new Map<string, Promise<[CanUseFormatter, CanUseFormatter]>>();

    public readonly formatFiles: FilesFormatter;
    public readonly formatFile: FileFormatter;
    public readonly formatText: TextFormatter;

    public constructor(biome: Biome, prettier: Prettier) {
        this.#biome = biome;
        this.#prettier = prettier;

        this.formatFiles = this.#formatFiles.bind(this);
        this.formatFile = this.#formatFile.bind(this);
        this.formatText = this.#formatText.bind(this);
    }

    async #formatFiles(
        files: readonly string[],
        options: FileFormatterOptions = {}
    ): Promise<void> {
        const cwd = Path.resolve(options.cwd ?? '.');
        const formatters = await this.#getFormatters(cwd, options);
        const format = options.unsafeFallback === true ? tryFormatFiles : formatWithPreferred;
        await format(
            files.filter(file => !isMarkdown(file)),
            formatters,
            cwd
        );
        await format(
            files.filter(file => isMarkdown(file)),
            markdownFormatters(formatters),
            cwd
        );
    }

    async #formatFile(filePath: string, options?: FileFormatterOptions): Promise<void> {
        return this.#formatFiles([filePath], options);
    }

    async #formatText(text: string, options: TextFormatterOptions = {}): Promise<string> {
        const cwd = Path.resolve(options.cwd ?? '.');
        // A path that doesn't exist, so the result doesn't depend on the disk (see `TextFormatter`)
        const filePath =
            options.fileName === undefined
                ? Path.join(cwd, `format-file${options.ext ?? '.js'}`)
                : Path.join(cwd, 'format-file.text', options.fileName);
        const formatters = await this.#getFormatters(cwd, options);
        if (options.unsafeFallback !== true) {
            const [preferred] = formatters;
            if (!preferred) {
                return text;
            }
            try {
                return await preferred.formatText(text, filePath, cwd);
            } catch (error) {
                throw new FormatFileError(preferred.name, { cause: error });
            }
        }
        for (const { formatText } of formatters) {
            try {
                return await formatText(text, filePath, cwd);
            } catch {
                // This formatter failed: try the next
            }
        }
        return text;
    }

    /**
     * Usable formatters in order of preference: the requested one, or every usable one, configured first.
     *
     * @param cwd - absolute working directory, whose configs count
     * @param options - which formatter to use, if not every usable one
     * @returns formatters, most preferred first
     * @rejects {FormatterNotInstalledError} if the requested formatter is not installed, unless `unsafeFallback`
     */
    async #getFormatters(
        cwd: string,
        { formatter = 'inherit', unsafeFallback = false }: FileFormatterOptions
    ): Promise<readonly NamedFormatter[]> {
        let usability = this.#usability.get(cwd);
        if (!usability) {
            usability = Promise.all([
                this.#biome.canUseBiome(cwd),
                this.#prettier.canUsePrettier(cwd),
            ]);
            this.#usability.set(cwd, usability);
        }
        const [biomeUsability, prettierUsability] = await usability;
        // `null` also inherits
        const requested = formatter ?? 'inherit';

        const formatters: (NamedFormatter & { usable: CanUseFormatter })[] = [
            {
                name: 'biome',
                usable: biomeUsability,
                formatFiles: this.#biome.formatBiomeFiles,
                formatText: this.#biome.formatBiomeText,
            },
            {
                name: 'prettier',
                usable: prettierUsability,
                formatFiles: this.#prettier.formatPrettierFiles,
                formatText: this.#prettier.formatPrettierText,
            },
        ];
        const candidates = formatters.filter(
            ({ name }) => requested === 'inherit' || requested === name
        );
        const usable = candidates.filter(({ usable: canUse }) => canUse > 0);
        // `unsafeFallback` resolves whatever fails, so it leaves the content unformatted instead
        if (!unsafeFallback && requested !== 'inherit' && usable.length === 0) {
            throw new FormatterNotInstalledError(requested);
        }
        return usable.toSorted((a, b) => b.usable - a.usable);
    }
}
