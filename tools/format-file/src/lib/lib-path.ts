import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identifier } from 'haywire';

/**
 * Prettier's formatting options. They are only passed from `resolveConfig` to `format`, so only the path is spelled out.
 */
export interface PrettierOptions {
    readonly [option: string]: unknown;
    readonly filepath?: string;
}

/**
 * The part of Prettier's module that is used, as `import('prettier')` returns it.
 *
 * Declared here rather than imported from `prettier`: Prettier is an optional peer, so a published declaration that
 * imports it fails to type-check (with `skipLibCheck: false`) in a project that only installed Biome.
 * `importPrettier` checks that Prettier's module matches.
 */
export interface PrettierModule {
    readonly clearConfigCache: () => Promise<void>;
    readonly format: (source: string, options: PrettierOptions) => Promise<string>;
    readonly getFileInfo: (
        file: string,
        options: { readonly ignorePath: string; readonly resolveConfig: boolean }
    ) => Promise<{ readonly ignored: boolean }>;
    readonly resolveConfig: (
        file: string,
        options: { readonly editorconfig: boolean }
    ) => Promise<PrettierOptions | null>;
    readonly resolveConfigFile: (fileUrlOrPath?: string) => Promise<string | null>;
}
/**
 * Imports Prettier. Kept a function so that finding Prettier installed doesn't import it.
 */
export type PrettierImport = () => Promise<PrettierModule>;

/**
 * Path to the biome executable. Throws if biome is not installed.
 */
export const biomePathId = identifier<string>().named('biomePath');
/**
 * Import of Prettier. Throws if prettier is not installed.
 */
export const prettierImportId = identifier<PrettierImport>().named('prettierImport');

export const biomePath = (): string => {
    const fullPath = import.meta.resolve('@biomejs/biome/scripts/postinstall.js');
    return Path.join(fileURLToPath(fullPath), '../../bin/biome');
};

const importPrettier: PrettierImport = async () => import('prettier');

export const prettierImport = (): PrettierImport => {
    // Throws if Prettier is not installed, without importing it
    import.meta.resolve('prettier');
    return importPrettier;
};
