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

        const file = await findUp(['biome.json', 'biome.jsonc'], { cwd });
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
        await execFileAsync(
            this.#getBiomePath(),
            [
                'format',
                '--vcs-enabled=false',
                ...(skipUnmatched ? ['--no-errors-on-unmatched'] : []),
                '--write',
                ...formattable,
            ],
            { cwd }
        );
    }

    async #formatBiomeText(text: string, filePath: string, cwd: string): Promise<string> {
        return execWithInput(
            this.#getBiomePath(),
            ['format', '--vcs-enabled=false', `--stdin-file-path=${filePath}`],
            { input: text, cwd }
        );
    }
}
