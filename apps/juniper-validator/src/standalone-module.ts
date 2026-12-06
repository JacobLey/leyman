/**
 * Generate a module of validators at build time, so runtime imports them rather than compiling with Ajv: faster to
 * load, and usable where `new Function` is not allowed. Built on Ajv's standalone code.
 *
 * @see https://ajv.js.org/standalone.html
 */
import type { JsonSchema, Schema } from 'juniper';
import type { ValidatorOptions } from './lib/ajv.js';
import { _ } from 'ajv/dist/2020.js';
import standaloneCodeModule from 'ajv/dist/standalone/index.js';
import { defaultImport } from 'default-import';
import { isSchema } from 'juniper';
import { addMetadataKeywords, compile, createAjv } from './lib/ajv.js';
import { idnFormatName } from './lib/idn-format.js';
import { removeUnreadSchemas, schemaDeclarations } from './lib/schema-constants.js';

const standaloneCode = defaultImport(standaloneCodeModule);

/**
 * The source of a generated module of validators: write `js` and `dts` side by side, as `<name>.js` and `<name>.d.ts`.
 */
export interface StandaloneModule {
    /**
     * ES module exporting a `JuniperValidator` for each schema, by its key
     */
    js: string;
    /**
     * Its declarations
     */
    dts: string;
}

/**
 * Words JavaScript reserves in a module, which is strict mode code, and so can't name a binding: an export named by
 * one couldn't be imported under its own name.
 *
 * @see https://tc39.es/ecma262/#sec-keywords-and-reserved-words
 */
const reservedWords = new Set([
    'arguments',
    'await',
    'break',
    'case',
    'catch',
    'class',
    'const',
    'continue',
    'debugger',
    'default',
    'delete',
    'do',
    'else',
    'enum',
    'eval',
    'export',
    'extends',
    'false',
    'finally',
    'for',
    'function',
    'if',
    'implements',
    'import',
    'in',
    'instanceof',
    'interface',
    'let',
    'new',
    'null',
    'package',
    'private',
    'protected',
    'public',
    'return',
    'static',
    'super',
    'switch',
    'this',
    'throw',
    'true',
    'try',
    'typeof',
    'var',
    'void',
    'while',
    'with',
    'yield',
]);

/**
 * Names the generated module declares itself. No key can clash with them: a key only ever names an export, as an
 * alias (`export { juniperExport0 as Object }`), never a binding of the module.
 */
const names = {
    standalone: 'juniperStandalone',
    idn: 'juniperIdn',
    formats: 'juniperFormats',
    schemas: 'juniperSchemas',
} as const;

/**
 * The binding a key's validator is declared under, exported under the key.
 *
 * @param index - the key's index, among the sorted keys
 * @returns the name of the binding
 */
const exportBinding = (index: number): string => `juniperExport${index}`;

// https://tc39.es/ecma262/#prod-IdentifierName
const identifierPattern = /^[\p{ID_Start}$_][\p{ID_Continue}$\u{200C}\u{200D}]*$/v;

/**
 * Ajv's runtime helpers that its code for a JSON Schema may `require`, by module and property, and the export of
 * `juniper-validator/standalone` that replaces each. Any other is a feature generated code can't support, such as
 * `$async` schemas (`validation_error`), so it throws.
 */
const runtimeHelpers: ReadonlyMap<string, string> = new Map([
    ['ajv/dist/runtime/equal.default', 'isDeepEqual'],
    ['ajv/dist/runtime/ucs2length.default', 'ucs2length'],
]);

/**
 * How Ajv's code imports a runtime helper: `require("ajv/dist/runtime/equal").default`. No schema string can match it,
 * as Ajv writes a string as a JSON string, where `"` is escaped, and a regular expression as a literal, where `/` is.
 */
const helperPattern = /require\("(?<module>ajv\/[^"]+)"\)\.(?<property>\w+)/gv;

/**
 * Ajv's code options that `standaloneModule` sets itself, that can't be written into a module (`regExp`, a function),
 * or that Ajv only applies to the code it runs itself, not to its standalone code (`process`).
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/index.ts#L166-L180
 */
const unsupportedCodeOptions = ['esm', 'formats', 'process', 'regExp', 'source'] as const;

const passIdnFormats = '`standaloneModule({ schemas, ajv: { formats: idnFormats } })`';

/**
 * Check that each key can name an export.
 *
 * @param keys - keys of the schemas
 * @throws {Error} for the first key that can't
 */
const checkKeys = (keys: readonly string[]): void => {
    for (const key of keys) {
        if (!identifierPattern.test(key) || reservedWords.has(key)) {
            throw new Error(
                `Schema key ${JSON.stringify(key)} can't name an export: each key becomes a named export of the module, so it must be a JavaScript identifier and not a reserved word`
            );
        }
        if (key === '__proto__') {
            throw new Error(
                'Schema key "__proto__" can\'t name an export: an object literal, and most code reading one, takes `__proto__` for the prototype rather than a property'
            );
        }
    }
};

/**
 * Whether a format is `juniper-validator/idn`'s function for that format name, which generated code imports from there.
 *
 * @param name - the format's key in Ajv's `formats` option
 * @param format - format, as Ajv's `formats` option takes it
 * @returns whether it is
 */
const isIdnFormat = (name: string, format: unknown): boolean =>
    typeof format === 'function' &&
    (format as Partial<Record<typeof idnFormatName, string>>)[idnFormatName] === name;

/**
 * Whether Ajv writes a format into its code: a regular expression (a string is made one), or `true`, which ignores
 * the format. Ajv writes any other format as a read of the `formats` it is given, which in generated code are only
 * the built-in ones.
 *
 * @param format - format, as Ajv's `formats` option takes it
 * @returns whether it does
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/vocabularies/format/format.ts#L94-L106
 */
const isWrittenFormat = (format: unknown): boolean =>
    format === true || typeof format === 'string' || format instanceof RegExp;

/**
 * Whether a custom keyword's definition holds a function that runs at validation time (`validate`, or a `compile`
 * that returns one), which can't be written into the module. Keywords with only `code` or `macro`, which run when the
 * code is generated, can.
 *
 * @param definition - an entry of Ajv's `keywords` option
 * @returns whether it does
 */
const isRuntimeKeyword = (definition: unknown): boolean =>
    typeof definition === 'object' &&
    definition !== null &&
    ('validate' in definition || 'compile' in definition);

/**
 * Check that the Ajv options can be honoured by generated code.
 *
 * @param options - Ajv options
 * @param formats - entries of Ajv's `formats` option
 * @throws {Error} for an option generated code can't honour
 */
const checkOptions = (
    options: ValidatorOptions,
    formats: readonly (readonly [name: string, format: unknown])[]
): void => {
    for (const option of unsupportedCodeOptions) {
        if (options.code?.[option] !== undefined) {
            throw new Error(
                `standaloneModule doesn't support Ajv's \`code.${option}\` option: it sets \`code.source\`, \`code.esm\` and \`code.formats\` itself, a \`code.regExp\` engine can't be written into the module, and Ajv applies \`code.process\` only to code it runs itself`
            );
        }
    }
    // Ajv's code for it calls the Ajv instance (`self`), which generated code doesn't have
    // https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/index.ts#L187-L196
    if (options.$comment !== undefined) {
        throw new Error(
            "standaloneModule doesn't support Ajv's `$comment` option: Ajv's code for it calls the Ajv instance, which generated code doesn't have"
        );
    }
    const unwritable = formats
        .filter(([name, format]) => !isIdnFormat(name, format) && !isWrittenFormat(format))
        .map(([name]) => JSON.stringify(name));
    if (unwritable.length > 0) {
        throw new Error(
            `standaloneModule can't write formats ${unwritable.join(', ')} into the module: only a regular expression (or a string, made one) and \`true\` can be, not a function or an object. Generated code has ajv-formats' formats, \`iri\` and \`iri-reference\`, and \`idn-email\` and \`idn-hostname\` when \`idnFormats\` from \`juniper-validator/idn\` is passed`
        );
    }
    const runtimeKeywords = (options.keywords ?? [])
        .filter(definition => isRuntimeKeyword(definition))
        .map(definition => JSON.stringify((definition as { keyword: unknown }).keyword));
    if (runtimeKeywords.length > 0) {
        throw new Error(
            `standaloneModule can't write keywords ${runtimeKeywords.join(', ')} into the module: a keyword's \`validate\` or \`compile\` function runs as the value is validated, so it can't be. Define the keyword with \`code\` or \`macro\` instead, which run as the module is generated`
        );
    }
};

/**
 * Check that nothing in a schema is written into the module wrongly:
 *
 * - An `$id` holding `*\/`, which would end the comment Ajv writes it into (`/*# sourceURL=<$id> *\/`, unescaped), and
 * let the rest run as code.
 *
 * - An own `__proto__` key, which Ajv writes into an object literal (a `const`, an `enum` or a `default`), where it
 * sets the object's prototype rather than a property: `{ const: { __proto__: 1 } }` would accept `{}` and reject the
 * value it names. Ajv ignores `__proto__` in `properties` anyway.
 *
 * Every value is checked, wherever it is, rather than only subschemas, so no keyword holding a subschema can be missed.
 *
 * @param label - what to name the schema by in an error, such as `Schema "user"`
 * @param json - JSON Schema to check
 * @param idKeyword - the keyword of schema ids (Ajv's `schemaId` option)
 * @throws {Error} for an `$id` holding `*\/` or an own `__proto__` key
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/index.ts#L114-L117
 *
 * @see https://github.com/ajv-validator/ajv/issues/2679
 */
const checkContents = (label: string, json: unknown, idKeyword: string): void => {
    const pending: unknown[] = [json];
    while (pending.length > 0) {
        const value = pending.pop();
        if (typeof value !== 'object' || value === null) {
            continue;
        }
        const id = (value as Record<string, unknown>)[idKeyword];
        if (typeof id === 'string' && id.includes('*/')) {
            throw new Error(
                `${label} has an ${idKeyword} holding "*/", which standaloneModule can't write into the module (${JSON.stringify(id)}): Ajv writes each ${idKeyword} into a comment of its code, which "*/" would end`
            );
        }
        // @drop-when released https://github.com/ajv-validator/ajv/issues/2679
        if (Object.hasOwn(value, '__proto__')) {
            throw new Error(
                `${label} has a "__proto__" key, which standaloneModule can't write into the module: Ajv writes values such as a \`const\` into an object literal, where "__proto__" sets the prototype instead (ajv-validator/ajv#2679)`
            );
        }
        pending.push(...Object.values(value as Record<string, unknown>));
    }
};

/**
 * Check that a schema can be written into the module: an object (not a boolean schema), with nothing in it that
 * {@link checkContents} rejects.
 *
 * @param key - export name the schema is passed under, to name it by in an error
 * @param json - JSON Schema to check, Juniper's rendered
 * @param idKeyword - the keyword of schema ids (Ajv's `schemaId` option)
 * @throws {Error} for a schema that isn't an object, or that {@link checkContents} rejects
 */
const checkSchema = (key: string, json: unknown, idKeyword: string): void => {
    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
        throw new Error(
            `Schema ${JSON.stringify(key)} isn't a JSON Schema object: standaloneModule only takes objects (not boolean schemas)`
        );
    }
    checkContents(`Schema ${JSON.stringify(key)}`, json, idKeyword);
};

/**
 * Compare object keys by UTF-16 code units, as `Array#sort` does by default: unlike `localeCompare`, the same
 * everywhere. Keys are unique, so never equal.
 *
 * @param a - key
 * @param b - another key
 * @returns negative when `a` sorts first, positive when `b` does
 */
// eslint-disable-next-line sonarjs/strings-comparison -- By code unit on purpose, see above
const compareKeys = (a: string, b: string): number => (a < b ? -1 : 1);

/**
 * Generate Ajv's standalone code for one schema, on an Ajv instance of its own, as `makeValidator` compiles each
 * validator on its own: a `$ref` to another key's schema fails the same way, and keys may share an `$id`.
 *
 * @param key - the schema's key
 * @param schema - Juniper schema, or JSON Schema
 * @param options - Ajv options
 * @returns the validate function's code, its name, which the code declares, and its format functions read from
 * `formats`, with each runtime helper read from `juniper-validator/standalone`
 * @throws {Error} for a schema generated code can't hold, or that Ajv rejects
 */
const validateCode = (
    key: string,
    schema: JsonSchema<unknown> | Schema<unknown>,
    options: ValidatorOptions
): { code: string; name: string } => {
    const ajv = createAjv(options, {
        source: true,
        // Only the header differs, which is cut off (see below)
        esm: false,
        // Format functions are read from the `formats` parameter of that function
        formats: _`formats`,
    });
    const json = isSchema(schema) ? schema.toJSON({ schema: true }) : schema;
    checkSchema(key, json, ajv.opts.schemaId);
    // Ajv writes the schemas of its `schemas` option that a `$ref` reaches into the code too
    if (options.schemas) {
        const added = Object.entries(options.schemas);
        for (const [name, addedSchema] of added) {
            checkContents(
                `Schema ${JSON.stringify(name)} of Ajv's \`schemas\` option`,
                addedSchema,
                ajv.opts.schemaId
            );
        }
    }
    if (isSchema(schema)) {
        addMetadataKeywords(ajv, json);
    }
    const validate = compile(ajv, json, passIdnFormats);
    const name = String(validate.source!.validateName);
    // Ajv's code for one function starts with a header exporting it, which the module doesn't need: it returns the
    // function from the scope it wraps the code in. `"use strict"` changes nothing in a module, which is strict.
    // https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/standalone/index.ts#L29-L38
    const newline = ajv.opts.code.lines === true ? '\n' : '';
    const header = `"use strict";${newline}module.exports = ${name};${newline}module.exports.default = ${name};${newline}`;
    const source = standaloneCode(ajv, validate);
    // Unreachable with the Ajv this package pins: it guards an upgrade that changes the header
    /* c8 ignore next 5 */
    if (!source.startsWith(header)) {
        throw new Error(
            `standaloneModule doesn't recognise the code this version of Ajv generates: it doesn't start with ${JSON.stringify(header)}`
        );
    }
    // Ajv writes `require("ajv/dist/runtime/...")` even with `code.esm` (ajv-validator/ajv#2209), and a project
    // depending on juniper-validator can't resolve `ajv` itself under pnpm, so each becomes an export of ours
    const declarations = schemaDeclarations(
        validate,
        ajv.opts.code.es5 === true ? 'var' : 'const',
        newline
    );
    const code = removeUnreadSchemas(source.slice(header.length), declarations).replaceAll(
        helperPattern,
        (match, module, property) => {
            const helper = runtimeHelpers.get(`${module as string}.${property as string}`);
            if (helper === undefined) {
                throw new Error(
                    `standaloneModule doesn't support these schemas: Ajv's code for them needs \`${match}\`, which generated code can't import (an \`$async\` schema, for one)`
                );
            }
            return `${names.standalone}.${helper}`;
        }
    );
    return { code, name };
};

/**
 * Generate the source of a module exporting a ready `JuniperValidator` for each schema, for runtime to import rather
 * than compile with Ajv.
 *
 * Generated code imports only `juniper-validator/standalone` (and `juniper-validator/idn` when `idnFormats` is
 * passed), so it runs wherever this package is installed, without Ajv's compiler or Juniper. Each validator is
 * compiled on an Ajv instance of its own, as `makeValidator` does, so it behaves the same as `makeValidator`'s on the
 * same schema and options. The output only depends on the schemas, the options and the versions of this package and
 * Ajv, not on the order of the keys.
 *
 * @param params - required
 * @param params.schemas - schemas by export name: each key must be a JavaScript identifier, and not a reserved word
 * @param [params.typesFrom] - module specifier, relative to the generated file, of a module exporting each schema by
 * its key (e.g. `'../src/schemas.js'`), which the declarations type each validator by: by that module's export of the
 * same name, not by the schema passed here. Without it, each is `JuniperValidator<unknown>`
 * @param [params.ajv] - Ajv options, as `makeValidator` takes them. Code options it sets itself, formats that are
 * functions (other than `idnFormats`) and keywords with `validate` or `compile` functions throw: generated code can't
 * hold them
 * @returns the module's JavaScript and declarations
 * @throws {Error} for a key that can't name an export, an option generated code can't honour, a schema that isn't an
 * object, an `$id` holding `*\/`, an own `__proto__` key in a schema, or a schema Ajv rejects
 */
export const standaloneModule = ({
    schemas,
    typesFrom,
    ajv: options = {},
}: {
    readonly schemas: Readonly<Record<string, JsonSchema<unknown> | Schema<unknown>>>;
    readonly typesFrom?: string;
    readonly ajv?: ValidatorOptions;
}): StandaloneModule => {
    // Sorted, so the output doesn't depend on the order the keys were inserted in
    const keys = Object.keys(schemas).toSorted(compareKeys);
    checkKeys(keys);
    const formats = Object.entries(options.formats ?? {});
    checkOptions(options, formats);
    const hasIdnFormats = formats.some(([name, format]) => isIdnFormat(name, format));
    const formatsCode = hasIdnFormats ? names.formats : `${names.standalone}.formats`;

    const header = [
        "// Generated by juniper-validator's standaloneModule. Don't edit it: generate it again.",
    ];

    const js = [
        ...header,
        `import * as ${names.standalone} from "juniper-validator/standalone";`,
        ...(hasIdnFormats
            ? [
                  `import * as ${names.idn} from "juniper-validator/idn";`,
                  '',
                  `const ${names.formats} = { ...${names.standalone}.formats, ...${names.idn}.idnFormats };`,
              ]
            : []),
        ...keys.flatMap((key, index) => {
            const schema = schemas[key]!;
            const json = isSchema(schema)
                ? schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
                : schema;
            const { code, name } = validateCode(key, schema, options);
            return [
                '',
                // Ajv's code declares its own names (`validate10`, `schema11`...), so each schema's runs in a scope of
                // its own, where they can't clash with another's
                `const ${exportBinding(index)} = ${names.standalone}.fromStandalone((formats => {`,
                code,
                `return ${name};`,
                // An object literal can hold it as is: `checkSchema` rejects a `__proto__` key, the one it can't
                `})(${formatsCode}), ${JSON.stringify(json)});`,
            ];
        }),
        '',
        // Exported under an alias, so a key can be the name of a global that Ajv's code reads (`Object`, `isNaN`...)
        ...keys.map((key, index) => `export { ${exportBinding(index)} as ${key} };`),
        '',
    ].join('\n');

    const dts = [
        ...header,
        `import type * as ${names.standalone} from "juniper-validator/standalone";`,
        ...(typesFrom === undefined
            ? []
            : [`import type * as ${names.schemas} from ${JSON.stringify(typesFrom)};`]),
        '',
        ...keys.flatMap((key, index) => [
            `declare const ${exportBinding(index)}: ${names.standalone}.JuniperValidator<${
                typesFrom === undefined
                    ? 'unknown'
                    : `${names.standalone}.StandaloneType<typeof ${names.schemas}.${key}>`
            }>;`,
            `export { ${exportBinding(index)} as ${key} };`,
        ]),
        '',
    ].join('\n');

    return { js, dts };
};
