import type { Library, LibraryModule, Probe, ProbeId } from './libraries.js';
import type { Sample, SchemaId } from './schemas.js';
import type { Diagnostic } from './type-check.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { constants, gzip } from 'node:zlib';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv2020 } from 'ajv/dist/2020.js';
import AjvDraft04 from 'ajv-draft-04';
import ajvFormats from 'ajv-formats';
import { build } from 'esbuild';
import { defaultImport } from 'default-import';
import { alternativeLibraries, juniperLibrary, probeIds } from './libraries.js';
import { sampleName, samples, schemaIds } from './schemas.js';
import { packageRoot, typeCheck } from './type-check.js';

const addFormats = defaultImport(ajvFormats);
// eslint-disable-next-line @typescript-eslint/naming-convention -- Holds a class, so it is named like one
const Draft04 = defaultImport(AjvDraft04);

/**
 * Why each schema failed a check, or `null` where it passed.
 */
export type SchemaErrors = Readonly<Record<SchemaId, string | null>>;

/**
 * Which samples something gets wrong.
 */
export interface SampleResult {
    /**
     * Samples it accepts that are invalid, or rejects that are valid, by name.
     */
    readonly wrong: readonly string[];
    /**
     * Schemas whose samples couldn't be checked, and why.
     */
    readonly unchecked: Readonly<Partial<Record<SchemaId, string>>>;
}

/**
 * What the type checker did with a mistake: reported it, let it compile, or had nothing to check.
 */
export type ProbeResult =
    | 'caught'
    | 'compiles'
    | {
          /**
           * The error in the code without the mistake, which leaves the probe meaningless.
           */
          readonly broken: string;
      }
    | {
          /**
           * Why the library has no way to make the mistake.
           */
          readonly cannot: string;
      };

/**
 * Size of what a library needs to build the schemas and emit them, bundled and minified, in bytes.
 */
export type BundleResult =
    | { readonly error: string }
    | { readonly minified: number; readonly gzip: number };

/**
 * What one library did.
 */
export interface Results {
    /**
     * Why a schema isn't valid JSON Schema 2020-12: emitting it threw, or Ajv can't compile it outside strict mode.
     */
    readonly jsonSchema: SchemaErrors;
    /**
     * Why Ajv's strict mode rejects a schema.
     */
    readonly strict: SchemaErrors;
    /**
     * Samples the emitted JSON Schema gets wrong.
     */
    readonly schemaSamples: SampleResult;
    /**
     * Samples the inferred type gets wrong.
     */
    readonly typeSamples: SampleResult;
    /**
     * Its OpenAPI 3.0 output, or `null` where it has none.
     */
    readonly openApi30: {
        /**
         * Why the document holding every schema isn't valid OpenAPI 3.0, or `null` where it is.
         */
        readonly error: string | null;
        /**
         * Samples the OpenAPI 3.0 schemas get wrong.
         */
        readonly samples: SampleResult;
    } | null;
    readonly probes: Readonly<Record<ProbeId, ProbeResult>>;
    readonly bundle: BundleResult;
}

/**
 * A row of the report's table.
 */
export interface Row {
    readonly id: string;
    readonly title: string;
    readonly description: string;
    /**
     * The mistake the row is about, whose code each library's `probes` holds.
     */
    readonly probe?: ProbeId;
}

/**
 * One library's result in a row, as the table shows it.
 */
export interface Cell {
    readonly text: string;
}

/**
 * One library's results.
 */
export interface LibraryReport {
    readonly name: string;
    readonly packageName: string;
    readonly version: string;
    /**
     * The other packages it needs to emit JSON Schema, and their versions.
     */
    readonly with: readonly { readonly packageName: string; readonly version: string }[];
    /**
     * The code of each mistake, as the library writes it.
     */
    readonly probes: Readonly<Record<ProbeId, Probe>>;
    readonly results: Results;
    /**
     * Its results in the order of the report's `rows`.
     */
    readonly cells: readonly Cell[];
}

/**
 * The report the docs site shows.
 */
export interface Report {
    readonly generatedAt: string;
    readonly commit: string;
    readonly schemas: readonly SchemaId[];
    readonly samples: readonly Sample[];
    readonly rows: readonly Row[];
    readonly libraries: readonly LibraryReport[];
}

/**
 * What a report needs that isn't one of its results.
 */
export interface ReportOptions {
    /**
     * Commit the libraries ran at.
     */
    readonly commit: string;
    /**
     * When it ran, as an ISO 8601 string.
     */
    readonly generatedAt: string;
    /**
     * Libraries to run, defaulting to juniper and its alternatives.
     */
    readonly libraries?: readonly Library[];
}

/**
 * Longest error kept in the report, so one huge message doesn't swell it.
 */
const maxError = 300;
const truncate = (text: string): string =>
    text.length > maxError ? `${text.slice(0, maxError - 1)}…` : text;

const messageOf = (error: unknown): string =>
    truncate(Error.isError(error) ? error.message : String(error));

/**
 * Run something, keeping what it threw as its result.
 *
 * @param run - what to run
 * @returns its result, or the message of what it threw
 */
const attempt = <T>(run: () => T): { readonly error: string } | { readonly value: T } => {
    try {
        return { value: run() };
    } catch (error) {
        return { error: messageOf(error) };
    }
};

/**
 * Check a schema's samples with a validator.
 *
 * @param validators - each schema's validator, or why there is none
 * @returns which samples it gets wrong
 */
const checkSamples = (
    validators: Readonly<
        Record<
            SchemaId,
            { readonly error: string } | { readonly value: (data: unknown) => boolean }
        >
    >
): SampleResult => {
    const unchecked: Partial<Record<SchemaId, string>> = {};
    for (const id of schemaIds) {
        const validator = validators[id];
        if ('error' in validator) {
            unchecked[id] = validator.error;
        }
    }
    return {
        wrong: samples
            .filter(sample => {
                const validator = validators[sample.schema];
                return 'value' in validator && validator.value(sample.value) !== sample.valid;
            })
            .map(sample => sampleName(sample)),
        unchecked,
    };
};

const forEachSchema = <T>(run: (id: SchemaId) => T): Record<SchemaId, T> =>
    Object.fromEntries(schemaIds.map(id => [id, run(id)])) as Record<SchemaId, T>;

/**
 * Emit each schema as JSON Schema 2020-12, and check it with Ajv, in and out of strict mode.
 *
 * @param module - the library's module
 * @returns whether each schema is valid, compiles in strict mode, and gets its samples right
 */
const checkJsonSchemas = (
    module: LibraryModule
): Pick<Results, 'jsonSchema' | 'schemaSamples' | 'strict'> => {
    const validators = forEachSchema(id =>
        attempt(() => {
            const schema = module.jsonSchema(id) as object;
            // Outside strict mode, Ajv still checks the schema against the 2020-12 meta-schema, and resolves its
            // references. A new instance for each schema, so ids in one can't clash with another's
            const validate = addFormats(new Ajv2020({ strict: false, logger: false })).compile(
                schema
            );
            return { schema, validate: (data: unknown) => validate(data) };
        })
    );
    return {
        jsonSchema: forEachSchema(id => {
            const validator = validators[id];
            return 'error' in validator ? validator.error : null;
        }),
        strict: forEachSchema(id => {
            const validator = validators[id];
            if ('error' in validator) {
                return validator.error;
            }
            const compiled = attempt(() =>
                addFormats(new Ajv2020({ strict: true, logger: false })).compile(
                    validator.value.schema
                )
            );
            return 'error' in compiled ? compiled.error : null;
        }),
        schemaSamples: checkSamples(
            forEachSchema(id => {
                const validator = validators[id];
                return 'error' in validator ? validator : { value: validator.value.validate };
            })
        ),
    };
};

/**
 * The OpenAPI document every schema of a library is checked in.
 *
 * @param schemas - what goes in `components.schemas`
 * @returns a document with nothing but those schemas
 */
const openApiDocument = (schemas: Record<string, unknown>): object => ({
    openapi: '3.0.3',
    info: { title: 'Comparison', version: '1.0.0' },
    paths: {},
    components: { schemas },
});

/**
 * Emit every schema as OpenAPI 3.0, check the document holding them, and check their samples, each schema read from its
 * place in the document, as an OpenAPI tool reads it.
 *
 * @param module - the library's module
 * @returns whether the document is valid, and which samples its schemas get wrong
 */
const checkOpenApi = async (module: LibraryModule): Promise<Results['openApi30']> => {
    const { openApi30 } = module;
    if (!openApi30) {
        return null;
    }
    const emitted = attempt(() => openApiDocument(openApi30()));
    if ('error' in emitted) {
        return {
            error: emitted.error,
            samples: checkSamples(forEachSchema(() => emitted)),
        };
    }
    const document = emitted.value;
    let invalid: string | null = null;
    try {
        // It dereferences the document in place
        await SwaggerParser.validate(structuredClone(document) as never);
    } catch (error) {
        invalid = messageOf(error);
    }
    // OpenAPI 3.0's schemas extend JSON Schema draft 4, with `nullable`, which Ajv reads as 3.0.3 does
    const ajv = addFormats(new Draft04({ strict: false, logger: false }));
    ajv.addSchema(document, 'openapi');
    return {
        error: invalid,
        samples: checkSamples(
            forEachSchema(id =>
                attempt(() => {
                    const validate = ajv.getSchema(`openapi#/components/schemas/${id}`);
                    if (!validate) {
                        throw new Error(`No schema at #/components/schemas/${id}`);
                    }
                    return (data: unknown) => validate(data) as boolean;
                })
            )
        ),
    };
};

/**
 * Virtual files for one library: its samples, each assigned to the schema's inferred type on a line of its own, and
 * each probe's code with and without its mistake.
 *
 * @param library - whose samples and probes to write
 * @returns file contents, keyed by file name
 */
const typeCheckFiles = (library: Library): Record<string, string> => {
    const files: Record<string, string> = {
        [`${library.module}.samples.ts`]: [
            `import type { Types } from './libraries/${library.module}.js';`,
            ...samples.map(
                ({ schema, value }, index) =>
                    `export const sample${index}: Types['${schema}'] = ${JSON.stringify(value)};`
            ),
        ].join('\n'),
    };
    for (const id of probeIds) {
        const probe = library.probes[id];
        if ('cannot' in probe) {
            continue;
        }
        files[`${library.module}.${id}.control.ts`] = `${library.imports}\n${probe.control};\n`;
        files[`${library.module}.${id}.mistake.ts`] = `${library.imports}\n${probe.mistake};\n`;
    }
    return files;
};

/**
 * Read a library's results from the type checker.
 *
 * @param library - whose files were checked
 * @param diagnostics - diagnostics of its virtual files
 * @returns which samples its types get wrong, and what it did with each probe
 */
const typeResults = (
    library: Library,
    diagnostics: Readonly<Record<string, readonly Diagnostic[]>>
): Pick<Results, 'probes' | 'typeSamples'> => {
    const sampleDiagnostics = diagnostics[`${library.module}.samples.ts`]!;
    // The first line imports the types, and each sample is on a line of its own after it
    const importError = sampleDiagnostics.find(({ line }) => line === 0);
    const rejected = new Set(sampleDiagnostics.map(({ line }) => line - 1));
    return {
        typeSamples: importError
            ? {
                  wrong: [],
                  unchecked: forEachSchema(() => truncate(importError.message)),
              }
            : {
                  wrong: samples
                      .filter((sample, index) => rejected.has(index) === sample.valid)
                      .map(sample => sampleName(sample)),
                  unchecked: {},
              },
        probes: Object.fromEntries(
            probeIds.map(id => {
                const probe = library.probes[id];
                if ('cannot' in probe) {
                    return [id, { cannot: probe.cannot }];
                }
                const [controlError] = diagnostics[`${library.module}.${id}.control.ts`]!;
                if (controlError) {
                    return [id, { broken: truncate(controlError.message) }];
                }
                return [
                    id,
                    diagnostics[`${library.module}.${id}.mistake.ts`]!.length > 0
                        ? 'caught'
                        : 'compiles',
                ];
            })
        ) as Record<ProbeId, ProbeResult>,
    };
};

/**
 * Bundle what a library needs to build the schemas and emit them, as an app would: its module in `libraries/`, which
 * imports nothing else.
 *
 * @param library - what to bundle
 * @returns its sizes, or why it couldn't be bundled
 */
const bundleSize = async (library: Library): Promise<BundleResult> => {
    try {
        const { outputFiles } = await build({
            entryPoints: [Path.join(packageRoot, 'dist', 'libraries', `${library.module}.js`)],
            bundle: true,
            minify: true,
            format: 'esm',
            platform: 'browser',
            write: false,
            logLevel: 'silent',
        });
        const code = outputFiles[0]!.contents;
        const gzipped = await promisify(gzip)(code, { level: constants.Z_BEST_COMPRESSION });
        return { minified: code.byteLength, gzip: gzipped.byteLength };
    } catch (error) {
        return { error: messageOf(error) };
    }
};

/**
 * How errors per schema read in a cell.
 *
 * @param errors - each schema's error
 * @returns the cell's text
 */
const schemaErrorsCell = (errors: SchemaErrors): string => {
    const failed = schemaIds.filter(id => errors[id] !== null).map(id => `${id}: ${errors[id]!}`);
    return failed.length === 0
        ? `All ${schemaIds.length} schemas`
        : `${schemaIds.length - failed.length} of ${schemaIds.length}. ${failed.join('; ')}`;
};

/**
 * How samples that couldn't be checked read in a cell, with their schemas and why.
 *
 * @param unchecked - why each schema's samples couldn't be checked
 * @returns the cell's sentence about them, if any
 */
const uncheckedSentence = (unchecked: SampleResult['unchecked']): string[] => {
    const ids = schemaIds.filter(id => unchecked[id] !== undefined);
    if (ids.length === 0) {
        return [];
    }
    const count = samples.filter(({ schema }) => unchecked[schema] !== undefined).length;
    const reasons = new Set(ids.map(id => unchecked[id]!));
    // One failure that left nothing to check, such as the whole document failing to emit, is said once
    const text =
        ids.length === schemaIds.length && reasons.size === 1
            ? [...reasons].join('')
            : ids.map(id => `${id} (${unchecked[id]!})`).join('; ');
    return [`${count} not checked: ${text}`];
};

/**
 * How many samples were right, of those checked.
 *
 * @param right - samples it gets right
 * @param checked - samples that could be checked
 * @returns the cell's sentence about them, if any were checked
 */
const countSentence = (right: number, checked: number): string[] => {
    if (checked === samples.length) {
        return [`${right} of ${samples.length}`];
    }
    return checked === 0 ? [] : [`${right} of ${checked} checked`];
};

/**
 * How a sample result reads in a cell. Samples that couldn't be checked are counted apart from those checked, so they
 * read as neither right nor wrong.
 *
 * @param result - the samples it gets wrong
 * @returns the cell's text
 */
const samplesCell = ({ wrong, unchecked }: SampleResult): string => {
    const checked = samples.filter(({ schema }) => unchecked[schema] === undefined);
    const right = checked.length - wrong.length;
    if (right === samples.length) {
        return `All ${samples.length} samples`;
    }
    const wrongNames = new Set(wrong);
    const describe = (isValid: boolean, verb: string): string[] => {
        const names = samples
            .filter(sample => sample.valid === isValid && wrongNames.has(sampleName(sample)))
            .map(sample => sampleName(sample));
        return names.length === 0 ? [] : [`${verb} ${names.join(', ')}`];
    };
    return [
        ...countSentence(right, checked.length),
        ...describe(false, 'Accepts'),
        ...describe(true, 'Rejects'),
        ...uncheckedSentence(unchecked),
    ]
        .map(text => `${text}.`)
        .join(' ');
};

const noOpenApi = 'No OpenAPI 3.0 output';

const bytesPerKilobyte = 1000;
const kilobytes = (bytes: number): string => `${(bytes / bytesPerKilobyte).toFixed(1)} kB`;

/**
 * How a probe reads in a cell.
 *
 * @param result - what the type checker did with the mistake
 * @returns the cell's text
 */
const probeCell = (result: ProbeResult): string => {
    if (result === 'caught') {
        return 'Compile error';
    }
    if (result === 'compiles') {
        return 'Compiles';
    }
    return 'cannot' in result
        ? `Can't be written: ${result.cannot}`
        : `Probe broken: ${result.broken}`;
};

/**
 * The table's rows, each with how a library's results read in it.
 */
const rows: readonly (Row & { readonly cell: (results: Results) => string })[] = [
    {
        id: 'json-schema',
        title: 'Valid JSON Schema 2020-12',
        description:
            'Each schema is emitted as JSON Schema 2020-12 and compiled by Ajv outside strict mode, which checks it against the 2020-12 meta-schema and resolves its references. Schemas that pass.',
        cell: ({ jsonSchema }) => schemaErrorsCell(jsonSchema),
    },
    {
        id: 'strict',
        title: "Compiles in Ajv's strict mode",
        description:
            'Each schema compiled by Ajv 2020-12 with strict: true and ajv-formats, which rejects unknown keywords and formats, and keywords for a type the schema does not have. Schemas that pass.',
        cell: ({ strict }) => schemaErrorsCell(strict),
    },
    {
        id: 'schema-samples',
        title: 'JSON Schema accepts the right samples',
        description:
            'Each schema has samples that are valid or invalid by design. Samples the emitted JSON Schema, compiled outside strict mode, gets right.',
        cell: ({ schemaSamples }) => samplesCell(schemaSamples),
    },
    {
        id: 'type-samples',
        title: 'Inferred type accepts the right samples',
        description:
            "The same samples, each assigned to the schema's inferred type and checked by TypeScript with strict and exactOptionalPropertyTypes. None breaks a rule a type can't express, such as a length, a pattern or a format. Samples the type gets right.",
        cell: ({ typeSamples }) => samplesCell(typeSamples),
    },
    {
        id: 'openapi-valid',
        title: 'Valid OpenAPI 3.0',
        description:
            "Every schema emitted for OpenAPI 3.0 and placed in components.schemas, with any definitions it needs, then the document checked by @apidevtools/swagger-parser against OpenAPI 3.0's own schema.",
        cell: ({ openApi30 }) => {
            if (!openApi30) {
                return noOpenApi;
            }
            return openApi30.error === null ? 'Valid' : `Invalid: ${openApi30.error}`;
        },
    },
    {
        id: 'openapi-samples',
        title: 'OpenAPI 3.0 schemas accept the right samples',
        description:
            "The same samples, each checked against its schema's place in that document, with references resolved in the document as OpenAPI resolves them. OpenAPI 3.0 has no way to type each item of a tuple. Samples the schemas get right.",
        cell: ({ openApi30 }) => (openApi30 ? samplesCell(openApi30.samples) : noOpenApi),
    },
    {
        id: 'wrong-type-keyword',
        title: 'A keyword for another type fails to compile',
        description: 'maxLength, a string keyword, set on a number. Whether TypeScript reports it.',
        probe: 'wrongTypeKeyword',
        cell: ({ probes }) => probeCell(probes.wrongTypeKeyword),
    },
    {
        id: 'misspelled-keyword',
        title: 'A misspelled keyword fails to compile',
        description: 'maxLength spelled maxLenght, on a string. Whether TypeScript reports it.',
        probe: 'misspelledKeyword',
        cell: ({ probes }) => probeCell(probes.misspelledKeyword),
    },
    {
        id: 'annotation-keyword',
        title: 'A keyword set as an annotation fails to compile',
        description:
            'maximum, a validation keyword, set through the API for annotations (metadata), which puts it in the emitted JSON Schema without the library itself enforcing it. Whether TypeScript reports it.',
        probe: 'annotationKeyword',
        cell: ({ probes }) => probeCell(probes.annotationKeyword),
    },
    {
        id: 'required-mismatch',
        title: 'A required key missing from properties fails to compile',
        description:
            "required lists foobar, where properties has fooBar. Whether TypeScript reports it. A library that derives required from the properties can't make this mistake.",
        probe: 'requiredMismatch',
        cell: ({ probes }) => probeCell(probes.requiredMismatch),
    },
    {
        id: 'bundle',
        title: 'Bundle size, minified and gzipped',
        description:
            'What it takes to build these schemas and emit them (as JSON Schema 2020-12 and, where there is one, OpenAPI 3.0), bundled by esbuild for the browser, minified, and gzipped at the best compression. Documentation only, never a test.',
        cell: ({ bundle }) =>
            'error' in bundle
                ? `Failed: ${bundle.error}`
                : `${kilobytes(bundle.gzip)} (${kilobytes(bundle.minified)} minified)`,
    },
];

/**
 * How a library's results read in the table.
 *
 * @param results - what it did
 * @returns its cells, in the order of the report's rows
 */
export const cellsOf = (results: Results): Cell[] =>
    rows.map(({ cell }) => ({ text: cell(results) }));

const versionOf = async (packageName: string): Promise<string> => {
    const packageJson = await readFile(
        Path.join(packageRoot, 'node_modules', packageName, 'package.json'),
        'utf8'
    );
    return (JSON.parse(packageJson) as { version: string }).version;
};

/**
 * Run every library through the checks. A library failing one is a result: only a problem with the comparison itself
 * throws.
 *
 * @param options - what it needs beyond the results
 * @returns report to publish
 */
export const createReport = async ({
    commit,
    generatedAt,
    libraries = [juniperLibrary, ...alternativeLibraries],
}: ReportOptions): Promise<Report> => {
    // One program for every library, so the libraries' declarations are read once
    const diagnostics = typeCheck(
        Object.assign({}, ...libraries.map(library => typeCheckFiles(library))) as Record<
            string,
            string
        >
    );
    const reports: LibraryReport[] = [];
    for (const library of libraries) {
        const module = await library.load();
        const results: Results = {
            ...checkJsonSchemas(module),
            ...typeResults(library, diagnostics),
            openApi30: await checkOpenApi(module),
            bundle: await bundleSize(library),
        };
        reports.push({
            results,
            name: library.name,
            packageName: library.packageName,
            version: await versionOf(library.packageName),
            with: await Promise.all(
                library.with.map(async packageName => ({
                    packageName,
                    version: await versionOf(packageName),
                }))
            ),
            probes: library.probes,
            cells: cellsOf(results),
        });
    }
    return {
        generatedAt,
        commit,
        samples,
        schemas: schemaIds,
        rows: rows.map(({ cell: _cell, ...row }) => row),
        libraries: reports,
    };
};

/**
 * Run the report, and write it to a file.
 *
 * @param path - where to write it
 * @param options - what it needs beyond the results
 */
export const writeReport = async (path: string, options: ReportOptions): Promise<void> => {
    const report = await createReport(options);
    await mkdir(Path.dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
};

/**
 * What a report run from the command line says about itself.
 *
 * @returns the time now, and the commit CI gave in `COMPARISON_COMMIT`, since Dagger's source has no `.git`
 */
export const environmentOptions = (): ReportOptions => ({
    // eslint-disable-next-line n/no-process-env -- The only way CI can say which commit it is
    commit: process.env.COMPARISON_COMMIT ?? 'local',
    generatedAt: Temporal.Now.instant().toString({ smallestUnit: 'millisecond' }),
});
