import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import type { ImportTarget } from '#internal/lib/hoist-references.js';
import type { SchemaGenerics, SerializationParams } from '#internal/lib/schema.js';
import type { JsonSchema, SchemaType } from '#internal/lib/types.js';
import { hoistReferences } from '#internal/lib/hoist-references.js';
import { AbstractSchema } from '#internal/lib/schema.js';
import { copyJson, definitionRef, isDeepStrictEqual } from '#internal/lib/utils.js';
import { CustomSchema } from './custom.js';

/**
 * A named source of JSON Schema documents, see {@link ImportedSchema}.
 */
export interface ImportedSchemaParams {
    /**
     * Name of the definition the document is emitted as. Must not be empty.
     */
    name: string;
    /**
     * The document in a dialect, called once per dialect: for `draft-2020-12` when the schema is created, and for
     * `openapi-3.0` when it is first serialized for OpenAPI 3.0, as a source may not serve that dialect. The document
     * is copied as soon as it is returned. Throws when the source has no document in that dialect.
     */
    document: (target: 'draft-2020-12' | 'openapi-3.0') => Readonly<Record<string, unknown>>;
}

/**
 * Options of {@link standardSchema}.
 *
 * @template IO - side of the source imported
 */
export interface StandardSchemaOptions<IO extends 'input' | 'output' = 'input' | 'output'> {
    /**
     * Which side of the source to import: what it accepts (`input`, the default) or what it produces (`output`).
     */
    io?: IO;
    /**
     * Passed to the source as is, e.g. Zod's `{ reused: 'ref' }`.
     */
    libraryOptions?: Record<string, unknown>;
}

/**
 * A definition of an imported document, and its JSON to compare against another import's.
 */
interface ImportedDefinition {
    readonly schema: CustomSchema<unknown>;
    readonly json: Readonly<Record<string, unknown>>;
}

/**
 * The definition schemas of every imported document, to tell them from definitions Juniper built.
 */
const importedDefinitions = new WeakSet<object>();

/**
 * Whether a value is an object built as a literal (or with a `null` prototype), which is what JSON parses to.
 *
 * @param value - value to check
 * @returns whether it is a plain object
 */
const isPlainObject = (value: unknown): boolean => {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
};

/**
 * A JSON Schema document written outside Juniper, emitted as definitions: the document itself under its name, and
 * each schema it references under a name of its own. Use {@link standardSchema} or {@link importedSchema}.
 *
 * A document's references are written against its own root, so they break once it is nested in another schema.
 * Each schema the document references is therefore hoisted into a definition, and the references rewritten to those
 * (see `hoistReferences`). The result is always emitted as a `$ref`, like a schema with `define(name)`.
 *
 * The same document imported twice under one name is one definition. Different documents under one name fail to
 * serialize, as do an import and a `define()` sharing a name.
 *
 * The `draft-2020-12` document is requested and hoisted when the schema is created, so the result doesn't depend on
 * when it is first serialized, and a document that can't be imported fails there. The `openapi-3.0` document is
 * requested when the schema is first serialized for OpenAPI 3.0, as a source may not serve it.
 *
 * @template T
 */
export class ImportedSchema<T> extends AbstractSchema<SchemaGenerics<T>> {
    readonly #name: string;
    readonly #document: ImportedSchemaParams['document'];
    readonly #hoisted = new Map<ImportTarget, ReturnType<typeof hoistReferences>>();
    readonly #definitions = new Map<string, ReadonlyMap<string, ImportedDefinition>>();

    /**
     * Not applicable.
     */
    declare public title: never;

    /**
     * Not applicable.
     */
    declare public allOf: never;

    /**
     * Not applicable.
     */
    declare public anyOf: never;

    /**
     * Not applicable.
     */
    declare public description: never;

    /**
     * Not applicable.
     */
    declare public default: never;

    /**
     * Not applicable.
     */
    declare public deprecated: never;

    /**
     * Not applicable.
     */
    declare public example: never;

    /**
     * Not applicable.
     */
    declare public examples: never;

    /**
     * Not applicable.
     */
    declare public readOnly: never;

    /**
     * Not applicable.
     */
    declare public writeOnly: never;

    /**
     * Not applicable.
     */
    declare public if: never;

    /**
     * Not applicable.
     */
    declare public metadata: never;

    /**
     * Not applicable.
     */
    declare public not: never;

    /**
     * Not applicable.
     */
    declare public nullable: never;

    /**
     * Not applicable.
     */
    declare public oneOf: never;

    /**
     * Not applicable.
     */
    declare public define: never;

    /**
     * Not applicable.
     */
    declare public ref: never;

    /**
     * @override
     * @throws {Error} when the name is empty, or the `draft-2020-12` document can't be requested or imported
     */
    public constructor({ name, document }: ImportedSchemaParams) {
        super();
        if (name === '') {
            throw new Error('The name of an imported schema must not be empty');
        }
        this.#name = name;
        this.#document = document;
        this.#getHoisted('draft-2020-12');
    }

    /**
     * Create a new instance of ImportedSchema. Use {@link standardSchema} or {@link importedSchema}.
     *
     * @param options - name and source of the document
     * @returns new imported schema
     */
    public static override create<T>(this: void, options: ImportedSchemaParams): ImportedSchema<T> {
        return new ImportedSchema(options);
    }

    /**
     * Juniper doesn't interpret the document, so it can't tell.
     *
     * @override
     */
    protected override acceptsNull(): null {
        return null;
    }

    /**
     * Every method that would return a changed copy is typed `never`, as the document is emitted as it is. Called
     * anyway (through a cast), it throws here rather than build a schema without its document.
     *
     * @override
     * @throws {Error} always
     */
    protected override getCloneParams(): never {
        throw new Error(
            `Imported schema "${this.#name}" can't be changed: only toJSON(), cast() and ['~standard'] apply to it`
        );
    }

    /**
     * Registers the document's definitions, and refers to the root's.
     *
     * @override
     */
    protected override toSchema(params: SerializationParams): JsonSchema<SchemaType<this>> {
        const definitions = params.definitions!;
        const target = params.openApi30 ? 'openapi-3.0' : 'draft-2020-12';
        for (const [name, definition] of this.#getDefinitions(target, definitions.path)) {
            const existing = definitions.schemas.get(name);
            // The same document imported elsewhere is the same definition, so its schema is registered again
            const isSame =
                existing !== undefined &&
                importedDefinitions.has(existing.schema) &&
                isDeepStrictEqual(existing.json, definition.json);
            ImportedSchema.registerDefinition(
                definitions,
                name,
                isSame ? existing.schema : definition.schema,
                params
            );
        }
        return { $ref: definitionRef(definitions.path, this.#name) };
    }

    /**
     * The document's definitions, with their references under `path`. The document is requested and hoisted once per
     * dialect, and the definitions built once per path, so serializing again registers the same schemas.
     *
     * @param target - dialect to serialize
     * @param path - `$ref` prefix of definitions
     * @returns definitions by name
     */
    #getDefinitions(target: ImportTarget, path: string): ReadonlyMap<string, ImportedDefinition> {
        const key = JSON.stringify([target, path]);
        let definitions = this.#definitions.get(key);
        if (!definitions) {
            definitions = new Map(
                this.#getHoisted(target)(path)
                    .entries()
                    .map(([name, json]) => {
                        const schema = CustomSchema.create<unknown>(json);
                        importedDefinitions.add(schema);
                        return [name, { schema, json }];
                    })
            );
            this.#definitions.set(key, definitions);
        }
        return definitions;
    }

    /**
     * The document of a dialect, hoisted. Requested once, and copied as soon as it is returned, so later changes to it
     * don't reach the schema.
     *
     * @param target - dialect to serialize
     * @returns definitions, given their `$ref` prefix
     */
    #getHoisted(target: ImportTarget): ReturnType<typeof hoistReferences> {
        let hoisted = this.#hoisted.get(target);
        if (!hoisted) {
            hoisted = hoistReferences(copyJson(this.#document(target)), this.#name, target);
            this.#hoisted.set(target, hoisted);
        }
        return hoisted;
    }
}

/**
 * Import a schema from any library that implements
 * [Standard JSON Schema](https://standardschema.dev/json-schema), such as Zod, to use inside Juniper schemas. The type
 * is inferred from the source.
 *
 * The source is asked for `draft-2020-12` when this is called, so a source that can't produce it (such as Zod for
 * `z.date()`) or a document that can't be imported throws here. It is asked for `openapi-3.0` when the schema is
 * first serialized for OpenAPI 3.0, as a source may not serve it. Draft-07 is converted from the draft 2020-12
 * document, as for every Juniper schema.
 *
 * Only what the source puts in its JSON Schema comes across. Checks that JSON Schema can't express, such as Zod's
 * `.refine()`, are left out by the source.
 *
 * @example
 * const user = standardSchema(z.object({ id: z.string() }), 'User');
 * const post = objectSchema({ properties: { author: user } });
 *
 * @template S - source
 * @template IO - side of the source imported
 * @param source - Standard JSON Schema source
 * @param name - name of the definition, e.g. `User`. Schemas it references are named after it, e.g. `User.Address`.
 * @param [options] - optional
 * @param [options.io] - import what the source accepts (`input`, the default) or what it produces (`output`)
 * @param [options.libraryOptions] - passed to the source as is
 * @returns schema emitted as a `$ref` to the definition, typed as the source's input or output. When `io` may be
 * either, it is typed as either.
 * @throws {Error} when the source has no `draft-2020-12` document, or it can't be imported
 */
export const standardSchema = <
    S extends StandardJSONSchemaV1,
    IO extends 'input' | 'output' = 'input',
>(
    source: S,
    name: string,
    { io, libraryOptions }: StandardSchemaOptions<IO> = {}
): ImportedSchema<
    IO extends 'output' ? StandardJSONSchemaV1.InferOutput<S> : StandardJSONSchemaV1.InferInput<S>
> =>
    ImportedSchema.create({
        name,
        document: target =>
            source['~standard'].jsonSchema[io ?? 'input']({ target, libraryOptions }),
    });

/**
 * Import a JSON Schema document written as draft 2020-12, to use inside Juniper schemas. For documents from a library
 * without Standard JSON Schema, such as TypeBox. Prefer {@link standardSchema} when the library implements it.
 *
 * __The document and typing are not validated__, besides its references. A document without `$schema` is taken to be
 * draft 2020-12.
 *
 * The document is copied and checked when imported. It can't be serialized for OpenAPI 3.0, as it only exists in one
 * dialect. Draft-07 is converted from it, as for every Juniper schema.
 *
 * @example
 * const node = importedSchema<Node>(Type.Cyclic({ ... }, 'Node'), 'Node');
 *
 * @template T - type the document describes
 * @param document - draft 2020-12 JSON Schema document, a plain object. Typed loosely, as libraries type their schemas
 * as interfaces.
 * @param name - name of the definition, e.g. `Node`. Schemas it references are named after it, e.g. `Node.Node`.
 * @returns schema emitted as a `$ref` to the definition
 * @throws {Error} when the document is not a plain object (or is a Standard Schema, for {@link standardSchema}), or,
 * naming the pointer, when a reference can't be resolved within the document, or it uses another dialect or a dynamic
 * reference
 */
export const importedSchema = <T>(document: object, name: string): ImportedSchema<T> => {
    const value: unknown = document;
    if (
        (typeof value === 'function' || (typeof value === 'object' && value !== null)) &&
        '~standard' in value
    ) {
        throw new Error(
            `Imported schema "${name}": the document is a Standard Schema ("~standard"), so import it with standardSchema() instead`
        );
    }
    if (!isPlainObject(value)) {
        throw new Error(`Imported schema "${name}": the document is not a plain JSON object`);
    }
    return ImportedSchema.create<T>({
        name,
        document: target => {
            if (target === 'openapi-3.0') {
                throw new Error(
                    `Imported schema "${name}" is a draft 2020-12 document, which can't be serialized for OpenAPI 3.0. Import it from a Standard JSON Schema source that serves "openapi-3.0" (standardSchema) instead.`
                );
            }
            return document as Readonly<Record<string, unknown>>;
        },
    });
};
