import type { GeneverOptions } from 'genever';

/**
 * Options of the mapper's `contentMappers` entry in `tsconfig.json`: the subset of genever's options that
 * apply to one document. Every mapped file of the project shares them.
 */
export type MapperOptions = Pick<
    GeneverOptions,
    | 'allowKeywords'
    | 'name'
    | 'openApi30'
    | 'openObjects'
    | 'parameterDefaults'
    | 'strict'
    | 'typedMinItems'
>;

/**
 * A problem with one option, reported by TypeScript at that option in `tsconfig.json`.
 */
export interface OptionDiagnostic {
    /**
     * Path to the option, inside the entry's `options` object.
     */
    readonly path: readonly (number | string)[];
    readonly messageText: string;
    readonly code: number;
}

/**
 * Diagnostic code of an invalid option.
 */
export const invalidOptionCode = 1;

/**
 * What an option's value must be.
 */
interface OptionRule {
    /**
     * As it completes "must be".
     */
    readonly expected: string;
    readonly isValid: (value: unknown) => boolean;
}

const aBoolean: OptionRule = {
    expected: 'a boolean',
    isValid: value => typeof value === 'boolean',
};

const rules: ReadonlyMap<string, OptionRule> = new Map(
    Object.entries({
        allowKeywords: {
            expected: 'an array of strings',
            isValid: value =>
                Array.isArray(value) && value.every(keyword => typeof keyword === 'string'),
        },
        name: {
            expected: 'a non-empty string',
            isValid: value => typeof value === 'string' && value !== '',
        },
        openApi30: aBoolean,
        openObjects: aBoolean,
        parameterDefaults: aBoolean,
        strict: aBoolean,
        typedMinItems: {
            expected: 'a non-negative integer',
            isValid: value => Number.isSafeInteger(value) && (value as number) >= 0,
        },
    } satisfies Record<keyof MapperOptions, OptionRule>)
);

/**
 * Read the options of a `contentMappers` entry.
 *
 * @param options - the entry's `options`, as TypeScript sent them
 * @returns options for genever, from every valid option, and a diagnostic for each invalid one
 */
export const parseOptions = (
    options: unknown
): { options: MapperOptions; diagnostics: OptionDiagnostic[] } => {
    const diagnostics: OptionDiagnostic[] = [];
    if (options === undefined || options === null) {
        return { options: {}, diagnostics };
    }
    if (typeof options !== 'object' || Array.isArray(options)) {
        diagnostics.push({
            path: [],
            messageText: 'genever-content-mapper options must be an object.',
            code: invalidOptionCode,
        });
        return { options: {}, diagnostics };
    }
    const valid: [string, unknown][] = [];
    for (const [key, value] of Object.entries(options)) {
        const rule = rules.get(key);
        if (rule?.isValid(value) === true) {
            valid.push([key, value]);
        } else {
            diagnostics.push({
                path: [key],
                messageText: rule
                    ? `Option '${key}' must be ${rule.expected}.`
                    : `Unknown option '${key}'.`,
                code: invalidOptionCode,
            });
        }
    }
    return { options: Object.fromEntries(valid), diagnostics };
};
