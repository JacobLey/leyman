import type { JuniperValidator } from 'juniper-validator';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { standaloneModule } from 'juniper-validator';

/**
 * Generate a module with `standaloneModule`, and import it.
 *
 * It is written inside this package (in `dist-test`), so its imports of `juniper-validator/standalone` and
 * `juniper-validator/idn` resolve to this package by its own name, as they would to the installed package elsewhere.
 * The directory is removed once the module is loaded.
 *
 * @param params - `standaloneModule`'s parameters
 * @returns the generated module's exports
 */
export const importStandalone = async (
    params: Parameters<typeof standaloneModule>[0]
): Promise<Readonly<Record<string, JuniperValidator<unknown>>>> => {
    const { js } = standaloneModule(params);
    const directory = await mkdtemp(path.join(import.meta.dirname, '..', 'standalone-'));
    try {
        const file = path.join(directory, 'validators.js');
        await writeFile(file, js);
        return (await import(pathToFileURL(file).href)) as Record<
            string,
            JuniperValidator<unknown>
        >;
    } finally {
        await rm(directory, { recursive: true });
    }
};
