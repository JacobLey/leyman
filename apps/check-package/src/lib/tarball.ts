import type { Package } from '@arethetypeswrong/core';
import { createPackageFromTarballData } from '@arethetypeswrong/core';

/**
 * The fields of `package.json` that say how a package is loaded, and what is installed with it.
 */
export interface TarballPackageJson {
    readonly name: string;
    readonly bin?: unknown;
    readonly browser?: unknown;
    readonly exports?: unknown;
    readonly imports?: unknown;
    readonly main?: unknown;
    readonly module?: unknown;
    readonly types?: unknown;
    readonly typesVersions?: unknown;
    readonly typings?: unknown;
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly optionalDependencies?: Readonly<Record<string, string>>;
    readonly peerDependencies?: Readonly<Record<string, string>>;
}

/**
 * The package as it is published.
 */
export interface Tarball {
    /**
     * As Are The Types Wrong reads it.
     */
    readonly contents: Package;
    /**
     * Paths of the files, relative to the package, with `/` separators.
     */
    readonly files: readonly string[];
    /**
     * The published `package.json`, where the package manager resolved `workspace:` and `catalog:` versions and applied
     * `publishConfig`.
     */
    readonly packageJson: TarballPackageJson;
    /**
     * Reads one of `files` as text.
     */
    readonly read: (file: string) => string;
}

/**
 * Reads a tarball.
 *
 * @param data - the packed package
 * @returns its files and `package.json`
 */
export const readTarball = (data: Uint8Array): Tarball => {
    const contents = createPackageFromTarballData(data);
    const directory = `/node_modules/${contents.packageName}/`;
    const read = (file: string): string => contents.readFile(`${directory}${file}`);
    return {
        contents,
        read,
        files: contents.listFiles().map(file => file.slice(directory.length)),
        packageJson: JSON.parse(read('package.json')) as TarballPackageJson,
    };
};
