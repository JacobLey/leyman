import type { SchemaId } from './schemas.js';

/**
 * A mistake in a schema, written in each library's API, that the type checker may or may not catch.
 */
export const probeIds = [
    'wrongTypeKeyword',
    'misspelledKeyword',
    'annotationKeyword',
    'requiredMismatch',
] as const;

/**
 * One of the mistakes.
 */
export type ProbeId = (typeof probeIds)[number];

/**
 * A mistake as one library writes it.
 */
export type Probe =
    | {
          /**
           * The same code without the mistake, which must compile for the probe to mean anything.
           */
          readonly control: string;
          /**
           * The code with the mistake.
           */
          readonly mistake: string;
      }
    | {
          /**
           * Why the library has no way to make the mistake.
           */
          readonly cannot: string;
      };

/**
 * What each library's module in `libraries/` exports, besides its `Types`.
 */
export interface LibraryModule {
    /**
     * A schema as JSON Schema 2020-12.
     */
    readonly jsonSchema: (id: SchemaId) => unknown;
    /**
     * Every schema as OpenAPI 3.0: what goes in `components.schemas`, each schema under its id. Missing where the
     * library has no OpenAPI 3.0 output.
     */
    readonly openApi30?: () => Record<string, unknown>;
}

/**
 * A library the report runs.
 */
export interface Library {
    readonly name: string;
    readonly packageName: string;
    /**
     * Other packages it needs to emit JSON Schema.
     */
    readonly with: readonly string[];
    /**
     * Its module in `libraries/`, which builds the schemas, emits them and exports `Types`: what is bundled, and where
     * the samples' types come from.
     */
    readonly module: string;
    /**
     * Imports that module.
     */
    readonly load: () => Promise<LibraryModule>;
    /**
     * The imports the probes' code needs.
     */
    readonly imports: string;
    readonly probes: Readonly<Record<ProbeId, Probe>>;
}

const derivedRequired = {
    cannot: '`required` comes from which properties are optional',
};

/**
 * The library the report is about, and the only one whose results are tested.
 */
export const juniperLibrary: Library = {
    name: 'Juniper',
    packageName: 'juniper',
    with: [],
    module: 'juniper',
    load: async () => import('./libraries/juniper.js'),
    imports: "import { numberSchema, objectSchema, stringSchema } from 'juniper';",
    probes: {
        wrongTypeKeyword: {
            control: 'numberSchema({ maximum: 10 })',
            mistake: 'numberSchema({ maxLength: 10 })',
        },
        misspelledKeyword: {
            control: 'stringSchema({ maxLength: 10 })',
            mistake: 'stringSchema({ maxLenght: 10 })',
        },
        annotationKeyword: {
            control: "numberSchema().metadata('x-unit', 'cm')",
            mistake: "numberSchema().metadata('maximum', 5)",
        },
        requiredMismatch: {
            control:
                "objectSchema({ properties: { fooBar: stringSchema() }, required: ['fooBar'] })",
            mistake:
                "objectSchema({ properties: { fooBar: stringSchema() }, required: ['foobar'] })",
        },
    },
};

/**
 * The libraries juniper is compared to.
 */
export const alternativeLibraries: readonly Library[] = [
    {
        name: 'TypeBox',
        packageName: 'typebox',
        with: [],
        module: 'typebox',
        load: async () => import('./libraries/typebox.js'),
        imports: "import { Type } from 'typebox';",
        probes: {
            wrongTypeKeyword: {
                control: 'Type.Number({ maximum: 10 })',
                mistake: 'Type.Number({ maxLength: 10 })',
            },
            misspelledKeyword: {
                control: 'Type.String({ maxLength: 10 })',
                mistake: 'Type.String({ maxLenght: 10 })',
            },
            annotationKeyword: {
                cannot: 'annotations go in the same options as keywords',
            },
            requiredMismatch: derivedRequired,
        },
    },
    {
        name: 'Zod',
        packageName: 'zod',
        with: [],
        module: 'zod',
        load: async () => import('./libraries/zod.js'),
        imports: "import * as z from 'zod';",
        probes: {
            wrongTypeKeyword: {
                control: 'z.number().max(10)',
                mistake: 'z.number().maxLength(10)',
            },
            misspelledKeyword: {
                control: 'z.string().max(10)',
                mistake: 'z.string().maxLenght(10)',
            },
            annotationKeyword: {
                control: "z.number().meta({ 'x-unit': 'cm' })",
                mistake: 'z.number().meta({ maximum: 5 })',
            },
            requiredMismatch: derivedRequired,
        },
    },
    {
        name: 'Zod Mini',
        packageName: 'zod',
        with: [],
        module: 'zod-mini',
        load: async () => import('./libraries/zod-mini.js'),
        imports: "import * as z from 'zod/mini';",
        probes: {
            wrongTypeKeyword: {
                control: 'z.number().check(z.maximum(10))',
                mistake: 'z.number().check(z.maxLength(10))',
            },
            misspelledKeyword: {
                control: 'z.string().check(z.maxLength(10))',
                mistake: 'z.string().check(z.maxLenght(10))',
            },
            annotationKeyword: {
                control: "z.number().check(z.meta({ 'x-unit': 'cm' }))",
                mistake: 'z.number().check(z.meta({ maximum: 5 }))',
            },
            requiredMismatch: derivedRequired,
        },
    },
    {
        name: 'Valibot',
        packageName: 'valibot',
        with: ['@valibot/to-json-schema'],
        module: 'valibot',
        load: async () => import('./libraries/valibot.js'),
        imports: "import * as v from 'valibot';",
        probes: {
            wrongTypeKeyword: {
                control: 'v.pipe(v.number(), v.maxValue(10))',
                mistake: 'v.pipe(v.number(), v.maxLength(10))',
            },
            misspelledKeyword: {
                control: 'v.pipe(v.string(), v.maxLength(10))',
                mistake: 'v.pipe(v.string(), v.maxLenght(10))',
            },
            annotationKeyword: {
                control: "v.pipe(v.number(), v.metadata({ 'x-unit': 'cm' }))",
                mistake: 'v.pipe(v.number(), v.metadata({ maximum: 5 }))',
            },
            requiredMismatch: derivedRequired,
        },
    },
];
