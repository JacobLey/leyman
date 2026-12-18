// Generates `src/zenstack/schema.ts`, the schema ZenStack's client reads, from `src/zenstack/schema.zmodel`, as
// ZenStack's CLI does (`zen generate`, through its TypeScript generator), then formats it with Biome, as the repository
// formats any source. Run by `nx run @leyman/e2e-lamassu-comparison:zenstack-generate`; the integration tests check
// that the committed file matches what this generates.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadDocument } from '@zenstackhq/language';
import { TsSchemaGenerator } from '@zenstackhq/sdk';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

/**
 * The generated schema, relative to the package.
 */
export const schemaFile = 'src/zenstack/schema.ts';

/**
 * Generates the schema from the model.
 *
 * @returns the file's content, formatted
 * @rejects {Error} When the model has errors
 */
export const generateSchema = async (): Promise<string> => {
    const loaded = await loadDocument(
        Path.join(packageRoot, 'src/zenstack/schema.zmodel'),
        [],
        true
    );
    if (!loaded.success) {
        throw new Error(`The model has errors:\n${loaded.errors.join('\n')}`);
    }
    const outDir = await mkdtemp(Path.join(tmpdir(), 'lamassu-comparison-zenstack-'));
    try {
        // Only the schema: the model and input types are for an app's own code, which has none here
        const generator = new TsSchemaGenerator();
        await generator.generate(loaded.model, {
            outDir,
            lite: false,
            liteOnly: false,
            importWithFileExtension: '.js',
            generateModelTypes: false,
            generateInputTypes: false,
        });
        const generated = await readFile(Path.join(outDir, 'schema.ts'), 'utf8');
        const formatting = promisify(execFile)(
            Path.join(packageRoot, 'node_modules/.bin/biome'),
            ['format', `--stdin-file-path=${schemaFile}`],
            { cwd: packageRoot, encoding: 'utf8' }
        );
        formatting.child.stdin!.end(generated);
        try {
            const { stdout } = await formatting;
            return stdout;
        } catch (error) {
            throw new Error(
                `Biome failed to format the schema:\n${(error as { readonly stderr: string }).stderr}`,
                { cause: error }
            );
        }
    } finally {
        await rm(outDir, { recursive: true, force: true });
    }
};

if (import.meta.main) {
    await writeFile(Path.join(packageRoot, schemaFile), await generateSchema());
}
