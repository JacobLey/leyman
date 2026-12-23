import type { Directory } from 'parse-cwd';
import type { GeneverOptions } from './genever.js';
import { readFile, stat } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatText } from 'format-file';
import { parseCwd } from 'parse-cwd';
import { populateFile, PopulateFilesOwnershipError } from 'populate-files';
import { generate, header } from './genever.js';
import { readTypedMinItems } from './lib/convert.js';
import { GeneverOutputError } from './lib/errors.js';
import { fetchTimeout, loadReferences } from './lib/load.js';
import {
    generatorIdentity,
    isUpToDate,
    readIfExists,
    recordInputs,
} from './lib/manifest-inputs.js';
import { inputDialect } from './lib/openapi.js';
import { isYaml, parseText } from './lib/parse.js';

/**
 * @import { GeneverError, GeneverLoadError } from './lib/errors.js'
 * @import { PopulateFilesCheckError } from 'populate-files'
 * @import { YAMLError } from 'yaml'
 */

/**
 * Options for {@link geneverFile}. The input file's own URL is the base URI, so it takes no `baseUri`.
 */
export interface GeneverFileOptions extends Omit<GeneverOptions, 'baseUri'> {
    /**
     * Fail if the output file is not up to date, rather than write it. It is only written with `false`.
     *
     * @default true, or false with `dryRun`
     */
    check?: boolean;
    /**
     * Directory that relative paths resolve from.
     *
     * @default process.cwd()
     */
    cwd?: Directory;
    /**
     * Load `http:` and `https:` URLs the schema references. Otherwise, only files are loaded.
     *
     * A list of hosts loads only URLs of those hosts, including where they redirect to.
     * A host matches on any port, unless it names one (`localhost:8080`), and `*.example.com`
     * matches subdomains of `example.com`, but not `example.com` itself.
     *
     * Each URL has 30 seconds to load, its redirects and body included, or it fails to load.
     *
     * @default true
     */
    fetch?: boolean | readonly string[];
    /**
     * Do not write the output file, nor fail if it is out of date, unless `check` is `true`. `updated` says whether it
     * would change.
     *
     * @default false
     */
    dryRun?: boolean;
    /**
     * Overwrite the output file even if genever didn't write it, or, with `signed` or `manifest`, if it was edited.
     *
     * @default false
     */
    force?: boolean;
    /**
     * Sign the output file with `generated-signature`, so edits to it are detected,
     * and refuse to overwrite a file that was edited or is not signed (unless `force`).
     *
     * @default false
     */
    signed?: boolean;
    /**
     * Path of a manifest (relative to `cwd`) to record the output in, with hashes of its inputs:
     * the files and URLs read, genever's version and the options. When checking, an output whose
     * manifest entry still matches is up to date without loading anything, so remote URLs are
     * not fetched: they are only re-fetched when generating. See populate-files' `manifest`.
     */
    manifest?: string;
    /**
     * Path of the TypeScript file to write.
     *
     * @default the input path, with a `.ts` extension instead of `.json`, `.yaml` or `.yml`
     */
    output?: string;
}

/**
 * Generate the text of a TypeScript file of types from a file, with the files and URLs it references.
 *
 * @param inputPath - absolute path to the input
 * @param options - see {@link GeneverFileOptions}
 * @returns formatted TypeScript source, and the text of every file and URL read, by URI
 * @rejects {GeneverError} if the schema is invalid, breaks a strict mode rule, is not supported, or can't be loaded
 * @rejects {TypeError} if `fetch` lists something that is not a host, or `typedMinItems` is not a non-negative integer
 * @rejects {SyntaxError | YAMLError} if the input can't be parsed
 */
export const generateFile = async (
    inputPath: string,
    options: Omit<GeneverFileOptions, 'cwd' | 'output'>
): Promise<{ content: string; sources: ReadonlyMap<string, string> }> => {
    const baseUri = pathToFileURL(inputPath).href;
    const inputText = await readFile(inputPath, 'utf8');
    const sources = new Map([[baseUri, inputText]]);
    const schema = parseText(inputText, isYaml(baseUri));
    const documentDialect = inputDialect(schema);
    const bundled = await loadReferences(schema, {
        baseUri,
        fetchTimeout,
        dialect: documentDialect ?? (options.openApi30 === true ? 'openapi-3.0' : 'draft-2020-12'),
        fetch: options.fetch ?? true,
        isDocument: documentDialect !== null,
        onRead: (uri, text) => {
            sources.set(uri, text);
        },
    });
    const content = await formatText(generate(bundled, { ...options, baseUri }).text, {
        ext: '.ts',
    });
    return { content, sources };
};

/**
 * Which file a path leads to, through links.
 *
 * @param path - absolute path
 * @returns the file's device and inode, or the path itself if it can't be read
 */
const fileIdentity = async (path: string): Promise<string> => {
    try {
        const { dev, ino } = await stat(path, { bigint: true });
        return `${dev}:${ino}`;
    } catch {
        return path;
    }
};

/**
 * Check a file isn't one of the schemas read, which writing it would replace.
 *
 * @param output - absolute path of the output
 * @param sources - URI of each file and URL read
 * @rejects {GeneverOutputError} if it is
 */
const assertNotSource = async (output: string, sources: Iterable<string>): Promise<void> => {
    const paths = [...sources]
        .filter(uri => uri.startsWith('file:'))
        .map(uri => fileURLToPath(uri));
    const [outputFile, ...files] = await Promise.all(
        [output, ...paths].map(async path => fileIdentity(path))
    );
    if (files.some(file => file === outputFile)) {
        throw new GeneverOutputError(output);
    }
};

/**
 * Check a file is genever's to overwrite: it starts with genever's header, or has nothing to lose.
 *
 * @param filePath - absolute path of the output
 * @rejects {PopulateFilesOwnershipError} if it has other content
 */
const assertGenerated = async (filePath: string): Promise<void> => {
    const existing = await readIfExists(filePath);
    if (existing !== null && existing.trim() !== '' && !existing.includes(header)) {
        throw new PopulateFilesOwnershipError({ filePath, reason: 'not-owned' });
    }
};

/**
 * Generate TypeScript types from a JSON Schema file, or OpenAPI document, in JSON or YAML, and check the output file
 * holds them, or with `check: false` write it.
 * Files and URLs it references are bundled into it first, so they become types in the same file.
 *
 * @param input - path to the JSON Schema file, or OpenAPI document. A `.yaml` or `.yml` file is read as YAML
 * @param [options] - optional, see {@link GeneverFileOptions}
 * @returns path of the output file, and whether it changed
 * @rejects {PopulateFilesCheckError} with `check` (the default), if the output file is not up to date
 * @rejects {GeneverError} if the schema is invalid, breaks a strict mode rule, or is not supported
 * @rejects {GeneverLoadError} if a referenced file or URL can't be loaded
 * @rejects {TypeError} if `fetch` lists something that is not a host, or `typedMinItems` is not a non-negative integer
 * @rejects {GeneverOutputError} if the output is the input, or a file it references
 * @rejects {PopulateFilesOwnershipError} if the output file is not one genever wrote, or, with `signed` or `manifest`, was edited
 * @rejects {SyntaxError | YAMLError} if the input can't be parsed
 */
export const geneverFile = async (
    input: string,
    options: GeneverFileOptions = {}
): Promise<{ output: string; updated: boolean }> => {
    // Checked before anything is read, as an output whose manifest entry matches is up to date without generating
    readTypedMinItems(options.typedMinItems);
    const shouldCheck = options.check ?? options.dryRun !== true;
    const cwd = await parseCwd(options.cwd ?? null);
    const inputPath = Path.resolve(cwd, input);
    const output = Path.resolve(
        cwd,
        options.output ?? `${inputPath.replace(/\.(?:json|ya?ml)$/iv, '')}.ts`
    );

    const baseUri = pathToFileURL(inputPath).href;
    const manifestPath =
        options.manifest === undefined ? null : Path.resolve(cwd, options.manifest);
    const identity = await generatorIdentity(options);
    if (
        manifestPath !== null &&
        shouldCheck &&
        (await isUpToDate({ manifestPath, output, baseUri, identity }))
    ) {
        return { output, updated: false };
    }

    const { content, sources } = await generateFile(inputPath, options);
    await assertNotSource(output, sources.keys());
    // With a manifest or a signature, populate-files decides, from the output's hash
    if (
        manifestPath === null &&
        !shouldCheck &&
        options.force !== true &&
        options.signed !== true
    ) {
        await assertGenerated(output);
    }

    const manifestInputs =
        manifestPath === null
            ? {}
            : { manifestInputs: recordInputs({ manifestPath, baseUri, identity, sources }) };
    const { updated } = await populateFile(
        options.signed === true
            ? { content, filePath: output, signed: true, ...manifestInputs }
            : { content, filePath: output, ...manifestInputs },
        {
            // Left out by default, so that the error says how to write
            ...(options.check !== undefined && { check: options.check }),
            dryRun: options.dryRun ?? false,
            force: options.force ?? false,
            manifest: manifestPath,
        }
    );
    return { output, updated };
};
