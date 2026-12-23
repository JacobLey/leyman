import { readFile } from 'node:fs/promises';
import { TrustedTscError } from './error.js';
import { parseJsonc } from './jsonc.js';

/**
 * What a tsconfig itself says about content mappers.
 */
export interface MapperConfig {
    /**
     * Each entry's `package`.
     */
    readonly packages: readonly string[];
    /**
     * Whether it may inherit content mappers: it extends another tsconfig, and doesn't set `contentMappers`, which would
     * replace any it inherits.
     */
    readonly mayInherit: boolean;
}

/**
 * Read the content mappers a tsconfig sets itself.
 *
 * It doesn't follow `extends`: TypeScript replaces an inherited list by the tsconfig's own, so the own list is all that
 * runs, and each of its packages is resolved from this tsconfig.
 *
 * @param configFile - path of the tsconfig
 * @returns its content mappers
 * @rejects {TrustedTscError} if it can't be read, or `contentMappers` isn't a list of packages
 */
export const readMapperConfig = async (configFile: string): Promise<MapperConfig> => {
    let config: { readonly contentMappers?: unknown; readonly extends?: unknown } | null;
    try {
        config = parseJsonc(await readFile(configFile, 'utf8')) as typeof config;
    } catch (error) {
        throw new TrustedTscError(`Can't read ${configFile}: ${(error as Error).message}`);
    }
    const contentMappers = config?.contentMappers;
    if (contentMappers === undefined) {
        return { packages: [], mayInherit: config?.extends !== undefined };
    }
    // `null` is no content mappers, as in any other option
    const entries = contentMappers ?? [];
    if (!Array.isArray(entries)) {
        throw new TrustedTscError(`contentMappers in ${configFile} must be an array.`);
    }
    const packages = (entries as readonly ({ readonly package?: unknown } | null)[]).map(
        entry => entry?.package
    );
    if (packages.some(name => typeof name !== 'string')) {
        throw new TrustedTscError(`Each of contentMappers in ${configFile} needs a package.`);
    }
    return { packages: packages as string[], mayInherit: false };
};
