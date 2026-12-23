import type { Supplier } from 'haywire';
import type { CanUseFormatter, FormatterFilesOptions } from '#types';
import { lstat } from 'node:fs/promises';
import Path from 'node:path';
import { findUp } from 'find-up';
import { execFileAsync, execWithInput } from './exec.js';

/**
 * Files that exist (or can't be checked, so Biome reports why). `--no-errors-on-unmatched` doesn't cover a missing
 * file: Biome 2.6.9 and later exit with an error (`fs/cantRead`) for one.
 *
 * @param files - files to check
 * @param cwd - directory relative files are resolved from, as Biome does
 * @returns files that aren't missing, in order
 */
const existingFiles = async (files: readonly string[], cwd: string): Promise<readonly string[]> => {
    const checked = await Promise.all(
        files.map(async file => {
            try {
                await lstat(Path.resolve(cwd, file));
                return file;
            } catch (error) {
                const isMissing =
                    Error.isError(error) && 'code' in error && error.code === 'ENOENT';
                return isMissing ? null : file;
            }
        })
    );
    return checked.filter(file => file !== null);
};

/**
 * The most characters of file names to pass to one process. Windows has the lowest limit, 32,767 for the whole command
 * line. The same limit is used everywhere, so files are formatted in the same batches on every platform.
 *
 * @see https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw
 */
const maxBatchLength = 24_000;

/**
 * Split files into batches that each fit on a command line.
 *
 * @param files - files, at least one
 * @returns batches, in order
 */
const batchFiles = (files: readonly string[]): readonly (readonly string[])[] => {
    const batches: string[][] = [];
    let length = Number.POSITIVE_INFINITY;
    for (const file of files) {
        // Quoted, with a space after it
        const fileLength = file.length + '"" '.length;
        if (length + fileLength > maxBatchLength) {
            batches.push([]);
            length = 0;
        }
        batches.at(-1)!.push(file);
        length += fileLength;
    }
    return batches;
};

/**
 * What Biome prints first to stderr when it doesn't format text from stdin because formatting is turned off for it
 * (such as `json.formatter.enabled: false`).
 *
 * @see https://github.com/biomejs/biome/blob/56538746c00fcd8e3ef8bad0a9bc59f024dc422d/crates/biome_cli/src/runner/impls/process_file/format.rs#L191-L197
 */
const notFormattedNotice =
    'The content was not formatted because the formatter is currently disabled.\n';

/**
 * Whether Biome failed only because formatting is turned off for the text. Biome then exits with 1 after echoing the
 * text unchanged to stdout and printing `notFormattedNotice`, with no structured report for stdin, so all three are
 * checked and any other failure still rejects.
 *
 * @param error - error from running Biome on the text
 * @param text - text passed to Biome
 * @returns true if the text was left unformatted because formatting is off
 */
const isNotFormatted = (error: unknown, text: string): boolean =>
    Error.isError(error) &&
    'code' in error &&
    error.code === 1 &&
    'stdout' in error &&
    error.stdout === text &&
    'stderr' in error &&
    typeof error.stderr === 'string' &&
    error.stderr.startsWith(notFormattedNotice);

/**
 * Biome formatter.
 *
 * Biome is an optional peer dependency, so its path is injected to allow simulating it being uninstalled.
 *
 * Every file passed is formatted, including ones that version control ignores: Biome's VCS integration is disabled.
 * The project's own `files.includes` still applies.
 *
 * Biome exits with an error when a file passed is ignored, unsupported or missing, unless told not to with
 * `--no-errors-on-unmatched`. Either way it writes every file it can before exiting.
 */
export class Biome {
    readonly #getBiomePath: Supplier<string>;

    public readonly canUseBiome: (cwd: string) => Promise<CanUseFormatter>;
    public readonly formatBiomeFiles: (
        files: readonly string[],
        options: FormatterFilesOptions
    ) => Promise<void>;
    public readonly formatBiomeText: (
        text: string,
        filePath: string,
        cwd: string
    ) => Promise<string>;

    public constructor(getBiomePath: Supplier<string>) {
        this.#getBiomePath = getBiomePath;

        this.canUseBiome = this.#canUseBiome.bind(this);
        this.formatBiomeFiles = this.#formatBiomeFiles.bind(this);
        this.formatBiomeText = this.#formatBiomeText.bind(this);
    }

    /**
     * Whether Biome is installed, and configured for `cwd`.
     *
     * @param cwd - directory a config is looked for from, upwards
     * @returns usability
     */
    async #canUseBiome(cwd: string): Promise<CanUseFormatter> {
        try {
            this.#getBiomePath();
        } catch {
            return 0;
        }

        const file = await findUp(['biome.json', 'biome.jsonc', '.biome.json', '.biome.jsonc'], {
            cwd,
        });
        return file === undefined ? 1 : 2;
    }

    async #formatBiomeFiles(
        files: readonly string[],
        { skipUnmatched, cwd }: FormatterFilesOptions
    ): Promise<void> {
        const formattable = skipUnmatched ? await existingFiles(files, cwd) : files;
        if (formattable.length === 0) {
            // Biome formats the working directory when given no files
            return;
        }
        // Biome finds its config from its working directory, and resolves relative paths from it
        for (const batch of batchFiles(formattable)) {
            await execFileAsync(
                this.#getBiomePath(),
                [
                    'format',
                    '--vcs-enabled=false',
                    ...(skipUnmatched ? ['--no-errors-on-unmatched'] : []),
                    '--write',
                    // What follows is a file, even if it starts with a `-`
                    '--',
                    ...batch,
                ],
                { cwd }
            );
        }
    }

    async #formatBiomeText(text: string, filePath: string, cwd: string): Promise<string> {
        try {
            return await execWithInput(
                this.#getBiomePath(),
                ['format', '--vcs-enabled=false', '--colors=off', `--stdin-file-path=${filePath}`],
                { input: text, cwd }
            );
        } catch (error) {
            if (isNotFormatted(error, text)) {
                return text;
            }
            throw error;
        }
    }
}
