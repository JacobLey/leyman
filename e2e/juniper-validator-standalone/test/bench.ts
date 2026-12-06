/**
 * Measures what the OpenAPI demo's four validators cost a cold process, built at runtime by `makeValidator` and
 * pre-built by `standaloneModule`, and prints the results as JSON. Not run in CI, as timings depend on the machine:
 * `nx run @leyman/e2e-juniper-validator-standalone:bench`.
 *
 * - `coldStart`: wall time of a fresh `node` process that loads the validators and validates one value with each,
 *   spawned `runs` times per variant (interleaved, so drift in the machine's load hits each alike), against a process
 *   that does nothing.
 * - `perCall`: time per `is` call once loaded, on a valid and an invalid note.
 * - `bytes`: the generated module's size, and the files each variant loads.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import * as spec from '@leyman/demo-openapi-spec';
import { makeValidator } from 'juniper-validator';
import * as prebuilt from '#generated/validators.js';

const runs = 30;
const warmups = 3;
const calls = 200_000;

const note = {
    id: '3f2c0a3e-6e8a-4a59-9c2b-1d2f3a4b5c6d',
    title: 'Groceries',
    body: 'Eggs, milk',
    createdAt: '2026-12-05T10:00:00Z',
};
const invalidNote = { ...note, createdAt: 'yesterday' };

const schemaNames = ['errorSchema', 'newNoteSchema', 'noteListSchema', 'noteSchema'] as const;

/**
 * Code that builds the validators with `makeValidator`.
 *
 * @param options - `makeValidator`'s options, as code
 * @returns ES module code
 */
const runtimeCode = (options: string): string =>
    [
        "const spec = await import('@leyman/demo-openapi-spec');",
        "const { makeValidator } = await import('juniper-validator');",
        `for (const name of ${JSON.stringify(schemaNames)}) makeValidator(spec[name], ${options}).is({});`,
    ].join('\n');

// What each process runs, as ES module code. Imports are dynamic, so `bytes` can register its hooks first
const variants = {
    bare: '',
    makeValidator: runtimeCode('{}'),
    validateSchemaFalse: runtimeCode('{ validateSchema: false }'),
    standalone: [
        "const validators = await import('#generated/validators.js');",
        'for (const validator of Object.values(validators)) validator.is({});',
    ].join('\n'),
} as const;
type Variant = keyof typeof variants;

/**
 * Run ES module code in a fresh process, from this package (so it resolves its dependencies).
 *
 * @param code - ES module code
 * @returns the process's output, rejecting when it fails
 */
const run = async (code: string): Promise<string> => {
    const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--input-type=module', '--eval', code],
        { cwd: new URL('..', import.meta.url), encoding: 'utf8' }
    );
    return stdout;
};

/**
 * The value at a quantile of sorted numbers (nearest rank).
 *
 * @param sorted - numbers, ascending
 * @param quantile - between 0 and 1
 * @returns the value
 */
const at = (sorted: readonly number[], quantile: number): number =>
    sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)]!;

/**
 * Round to a tenth.
 *
 * @param value - number
 * @returns rounded
 */
const round = (value: number): number => Math.round(value * 10) / 10;

const variantNames = Object.keys(variants) as Variant[];
const times = Object.fromEntries(variantNames.map(name => [name, [] as number[]])) as Record<
    Variant,
    number[]
>;
for (let iteration = 0; iteration < warmups + runs; iteration++) {
    for (const name of variantNames) {
        const start = performance.now();
        // One at a time, so processes don't compete for the machine
        await run(variants[name]);
        if (iteration >= warmups) {
            times[name].push(performance.now() - start);
        }
    }
}
const coldStart = Object.fromEntries(
    variantNames.map(name => {
        const sorted = times[name].toSorted((a, b) => a - b);
        return [name, { medianMs: round(at(sorted, 0.5)), p90Ms: round(at(sorted, 0.9)) }];
    })
);

/**
 * Nanoseconds per call of `fn`, over `calls` calls after as many to warm up.
 *
 * @param fn - function to time
 * @returns nanoseconds per call
 */
const perCallNs = (fn: () => unknown): number => {
    for (let index = 0; index < calls; index++) {
        fn();
    }
    const start = performance.now();
    for (let index = 0; index < calls; index++) {
        fn();
    }
    return round(((performance.now() - start) * 1e6) / calls);
};
const runtimeNote = makeValidator(spec.noteSchema);
const perCall = {
    makeValidator: {
        validNs: perCallNs(() => runtimeNote.is(note)),
        invalidNs: perCallNs(() => runtimeNote.is(invalidNote)),
    },
    standalone: {
        validNs: perCallNs(() => prebuilt.noteSchema.is(note)),
        invalidNs: perCallNs(() => prebuilt.noteSchema.is(invalidNote)),
    },
};

// Records each file the process resolves, ES module or CommonJS, and prints their sizes at exit
const recordFiles = [
    "import { registerHooks } from 'node:module';",
    "import { statSync } from 'node:fs';",
    'const files = new Set();',
    "registerHooks({ resolve: (specifier, context, next) => { const resolved = next(specifier, context); if (resolved.url.startsWith('file:')) files.add(resolved.url); return resolved; } });",
    "process.on('exit', () => { let bytes = 0; for (const file of files) bytes += statSync(new URL(file)).size; process.stdout.write(JSON.stringify({ modules: files.size, bytes })); });",
].join('\n');
const generated = await readFile(new URL(import.meta.resolve('#generated/validators.js')));
const bytes = {
    generatedModule: { bytes: generated.length, gzipBytes: gzipSync(generated).length },
    loaded: Object.fromEntries(
        await Promise.all(
            variantNames
                .filter(name => name !== 'bare')
                .map(
                    async (name): Promise<[Variant, unknown]> => [
                        name,
                        JSON.parse(await run(`${recordFiles}\n${variants[name]}`)),
                    ]
                )
        )
    ),
};

process.stdout.write(
    `${JSON.stringify({ node: process.version, runs, coldStart, perCall, bytes }, null, 2)}\n`
);
