import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import type {
    JsonSchema,
    JsonSchemaType,
    OpenApi30JsonSchema,
    ReservedWords,
    Schema,
    SchemaType,
    ToJsonParams,
    typeCache,
} from './types.js';
import { openApi30Null } from './constants.js';
import { toDraft07 } from './draft-07.js';
import { reservedWords } from './types.js';
import { openApiName } from './hoist-references.js';
import { copyJson, definitionRef, mergeAllOf, mergeRef } from './utils.js';

const allOfSym = Symbol('allOf');
const anyOfSym = Symbol('anyOf');
const conditionalsSym = Symbol('conditional');
const examplesSym = Symbol('examples');
const metadataSym = Symbol('metadata');
const notSym = Symbol('not');
const nullableSym = Symbol('nullable');
const oneOfSym = Symbol('oneOf');
/**
 * Internal: constructor param for a schema's reference. Not part of the public API.
 */
export const refSym = Symbol('ref');

export interface SchemaParams<T> {
    default?: NoInfer<T>;
    deprecated?: boolean;
    description?: string | null;
    readOnly?: boolean;
    writeOnly?: boolean;
    title?: string | null;
    [allOfSym]?: AbstractSchema<SchemaGenerics<T>>[];
    [anyOfSym]?: AbstractSchema<SchemaGenerics<T>>[][];
    [conditionalsSym]?: {
        if: AbstractSchema<SchemaGenerics<T>>;
        then: AbstractSchema<SchemaGenerics<T>> | null;
        else: AbstractSchema<SchemaGenerics<T>> | null;
    }[];
    [examplesSym]?: T[];
    [metadataSym]?: Record<string, unknown>;
    [notSym]?: AbstractSchema<SchemaGenerics<T>>[];
    [nullableSym]?: boolean;
    [oneOfSym]?: OneOf<AbstractSchema<SchemaGenerics<T>>>[];
    [refSym]?: SchemaRef<AbstractSchema<SchemaGenerics<T>>> | null;
}

/**
 * Reference to another schema, emitted as `$ref`.
 * Either an explicit `path` (`.ref()`), or a definition `name` (`.define()`) whose path is resolved when serializing.
 *
 * @template S - referenced schema
 */
export type SchemaRef<S> =
    | {
          name: null;
          path: string;
          schema: S;
          recursive?: undefined;
      }
    | {
          name: string;
          path: null;
          schema: null;
          /**
           * Definition that references itself. `schema` is set once the definition is built.
           */
          recursive: { schema: S | null };
      }
    | {
          name: string;
          path: null;
          schema: S;
          recursive?: undefined;
      };

/**
 * A `oneOf` group, with the property that tells its branches apart (OpenAPI `discriminator`), if any.
 *
 * @template S - branch schema
 */
export interface OneOf<S> {
    schemas: S[];
    discriminator: string | null;
}

export interface SchemaGenerics<T> {
    type: T;
    params: SchemaParams<this['type']>;
}

/**
 * Any Juniper schema of type `T` that can be passed to other schemas, such as `properties` or `arraySchema(...)`.
 * Unlike {@link Schema}, which only renders, it keeps what builders need. Use it to annotate a schema built elsewhere.
 *
 * @template T - type the schema describes
 */
export type NestableSchema<T> = AbstractSchema<SchemaGenerics<T>>;

export type ConditionalResult<T, E = T> =
    | {
          then: T;
          else: E;
      }
    | {
          then: T;
          else?: null;
      }
    | {
          then?: null;
          else: E;
      };

/**
 * Whether a schema may accept `null`, and whether it surely does.
 */
interface Nullability {
    isPossible: boolean;
    isSure: boolean;
}

/**
 * A serialized reference to a definition, with the definitions it registered.
 */
interface CachedReference {
    json: JsonSchema<unknown>;
    uses: ReadonlyMap<string, AbstractSchema<SchemaGenerics<unknown>>>;
}

/**
 * Definitions referenced while serializing, collected so they can be emitted once.
 */
export interface Definitions {
    /**
     * Prefix of every definition's `$ref`, e.g. `#/$defs/`.
     */
    path: string;
    /**
     * Serialized definitions by name. `json` is `null` while the definition itself is being serialized.
     */
    schemas: Map<
        string,
        { schema: AbstractSchema<SchemaGenerics<unknown>>; json: JsonSchema<unknown> | null }
    >;
    /**
     * Serialized references to definitions, by schema and composition. A definition used in many places is then only
     * serialized once, rather than once per path to it (twice per level of nested definitions).
     * Each keeps the definitions it registered, to register them again when it is reused.
     */
    cache: WeakMap<AbstractSchema<SchemaGenerics<unknown>>, Map<string, CachedReference>>;
    /**
     * Referenced schemas serialized to compare against, so many schemas derived from one only serialize it once.
     */
    referenced: WeakMap<AbstractSchema<SchemaGenerics<unknown>>, JsonSchema<unknown>>;
    /**
     * Definitions registered while serializing each cached reference, innermost last.
     */
    uses: Map<string, AbstractSchema<SchemaGenerics<unknown>>>[];
}

export interface SerializationParams {
    /**
     * Inside composition (e.g. `allOf`).
     *
     * Pass base type information to prevent unnecessary duplicates.
     */
    composition?: {
        type: string | null;
        nullable: boolean;
    };
    /**
     * Comply with OpenAPI 3.0 spec.
     */
    openApi30: boolean;
    /**
     * Collects definitions (`.define()`) referenced while serializing.
     */
    definitions?: Definitions | undefined;
}

const DEFS_PATH = '#/$defs/';
const COMPONENTS_PATH = '#/components/schemas/';

/**
 * Keywords that only annotate a schema, so they can sit next to a `$ref` without changing what it accepts.
 */
const annotationKeywords = new Set([
    'default',
    'deprecated',
    'description',
    'example',
    'examples',
    'readOnly',
    'title',
    'writeOnly',
]);

/**
 * Create an empty definitions collector.
 *
 * @param params - serialization params
 * @param params.openApi30 - OpenAPI 3.0 refs point at `components.schemas`
 * @param params.definitionsPath - explicit `$ref` prefix for definitions
 * @returns definitions collector
 */
const createDefinitions = ({
    openApi30,
    definitionsPath,
}: {
    openApi30: boolean;
    definitionsPath: string | undefined;
}): Definitions => ({
    path: definitionsPath ?? (openApi30 ? COMPONENTS_PATH : DEFS_PATH),
    schemas: new Map(),
    cache: new WeakMap(),
    referenced: new WeakMap(),
    uses: [],
});

/**
 * Serialized definitions, sorted by name so the output does not depend on the order they are used in.
 *
 * @param definitions - definitions collector
 * @returns definitions keyed by name
 */
const sortedDefinitions = (definitions: Definitions): Record<string, JsonSchema<unknown>> =>
    Object.fromEntries(
        definitions.schemas
            .entries()
            .toArray()
            .toSorted(([a], [b]) => (a < b ? -1 : Number(a > b)))
            .map(([name, { json }]) => [name, copyJson(json!)])
    );

/**
 * Options for {@link components}.
 */
export type ComponentsParams = Pick<ToJsonParams, 'definitionsPath' | 'openApi30'>;

// Assigned in `AbstractSchema`'s static block, which can access its private serialization.
let collectDefinitions: (
    schemas: readonly Schema<unknown>[],
    params: ComponentsParams
) => Record<string, JsonSchema<unknown>>;

/**
 * Base class for JSON Schema generation and serialization.
 *
 * @template T
 */
export abstract class AbstractSchema<T extends SchemaGenerics<any>>
    implements Schema<T['type']>, StandardJSONSchemaV1<T['type']>
{
    /**
     * "Abstract" convenient wrapper around `new` keyword.
     *
     * Child classes MUST implement method with proper typings.
     *
     * @param options - constructor parameters
     * @returns new schema instance
     */
    declare protected static create: (this: void, options?: any) => AbstractSchema<any>;

    readonly #allOf: AbstractSchema<T>[];
    readonly #anyOf: AbstractSchema<T>[][];
    readonly #conditionals: NonNullable<SchemaParams<any>[typeof conditionalsSym]>;
    readonly #default: T['type'] | undefined;
    readonly #deprecated: boolean;
    readonly #description: string | null;
    readonly #examples: T['type'][];
    readonly #metadata: Record<string, unknown>;
    readonly #nots: AbstractSchema<T>[];
    readonly #nullable: boolean;
    readonly #oneOf: OneOf<AbstractSchema<T>>[];
    readonly #readOnly: boolean;
    readonly #ref: SchemaRef<AbstractSchema<T>> | null;
    readonly #title: string | null;
    readonly #writeOnly: boolean;

    declare protected readonly schemaType?: JsonSchemaType;

    /**
     * Used to store type information.
     * Not actually defined and should not be accessed via JS.
     */
    declare public readonly [typeCache]: T;

    /**
     * Standard JSON Schema of the schema.
     * `types` is declared for type inference only, so `StandardJSONSchemaV1.InferInput` is the schema's type.
     * It is never defined at runtime, as the spec allows.
     *
     * @see https://github.com/standard-schema/standard-schema/blob/fddcc15431fcae2eccc97a2c9127d2a7f3152c10/packages/spec/src/index.ts
     */
    public readonly '~standard': {
        readonly version: 1;
        readonly vendor: 'juniper';
        readonly types?: StandardJSONSchemaV1.Types<T['type']> | undefined;
        readonly jsonSchema: {
            readonly input: (
                // eslint-disable-next-line unicorn/prefer-options-parameter -- Standard JSON Schema's own first parameter, then juniper's options
                standard?: Partial<StandardJSONSchemaV1.Options>,
                options?: Omit<ToJsonParams, 'openApi30'>
            ) => JsonSchema<T['type']>;
            readonly output: (
                // eslint-disable-next-line unicorn/prefer-options-parameter -- Standard JSON Schema's own first parameter, then juniper's options
                standard?: Partial<StandardJSONSchemaV1.Options>,
                options?: Omit<ToJsonParams, 'openApi30'>
            ) => JsonSchema<T['type']>;
        };
    } = {
        version: 1,
        vendor: 'juniper',
        jsonSchema: {
            input: (
                // eslint-disable-next-line unicorn/prefer-options-parameter -- Standard JSON Schema's own first parameter, then juniper's options
                standard?: Partial<StandardJSONSchemaV1.Options>,
                options?: Omit<ToJsonParams, 'openApi30'>
            ): JsonSchema<T['type']> => {
                const target = standard?.target;
                if (target === undefined || target === 'draft-2020-12') {
                    return this.toJSON({ ...options });
                }
                if (target === 'openapi-3.0') {
                    return this.toJSON({ ...options, openApi30: true });
                }
                if (target === 'draft-07') {
                    return toDraft07(this.toJSON({ ...options }));
                }
                throw new Error(`JSON Schema target: "${target}" not supported`);
            },
            output: (
                // eslint-disable-next-line unicorn/prefer-options-parameter -- Standard JSON Schema's own first parameter, then juniper's options
                standard?: Partial<StandardJSONSchemaV1.Options>,
                options?: Omit<ToJsonParams, 'openApi30'>
            ): JsonSchema<T['type']> => this['~standard'].jsonSchema.input(standard, options),
        },
    };

    /**
     * Create instance of Schema. See `create` for convenient wrapper.
     *
     * @param [options] - optional
     * @param [options.title] - Add title to schema
     * @param [options.description] - Add description to schema
     * @param [options.deprecated] - flag schema as deprecated
     * @param [options.readOnly] - value should not be modified
     * @param [options.writeOnly] - value should be hidden
     * @returns new schema instance
     */
    public constructor(options: T['params'] = {}) {
        // The caller's own objects are copied, so changing one later doesn't change the schema
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- Typed by the subclass's generics, which are `any` here
        this.#default = copyJson(options.default);
        this.#deprecated = options.deprecated ?? false;
        this.#description = options.description ?? null;
        this.#readOnly = options.readOnly ?? false;
        this.#title = options.title ?? null;
        this.#writeOnly = options.writeOnly ?? false;
        this.#allOf = (options[allOfSym] ?? []) as AbstractSchema<T>[];
        this.#anyOf = (options[anyOfSym] ?? []) as AbstractSchema<T>[][];
        this.#conditionals = options[conditionalsSym] ?? [];
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- Typed by the subclass's generics, which are `any` here
        this.#examples = copyJson(options[examplesSym] ?? []);
        this.#metadata = copyJson(options[metadataSym] ?? {});
        this.#nots = (options[notSym] ?? []) as AbstractSchema<T>[];
        this.#nullable = options[nullableSym] ?? false;
        this.#oneOf = (options[oneOfSym] ?? []) as OneOf<AbstractSchema<T>>[];
        this.#ref = (options[refSym] ?? null) as SchemaRef<AbstractSchema<T>> | null;
    }

    /**
     * Generate the JSON Schema document.
     *
     * The output should be passed to a validator library like [ajv](https://www.npmjs.com/package/ajv)
     * or serialized for export. With `openApi30: true` it is typed as an {@link OpenApi30JsonSchema},
     * which OpenAPI libraries' 3.0 schema types accept.
     *
     * The structure being described by the schema can be extracted via `SchemaType`.
     *
     * The output is deterministic: the same schema always serializes to the same JSON,
     * and `$defs` are sorted by name, so committed output only changes when the schema does.
     *
     * @example
     * const schema = StringSchema.create().enums(['a', 'b'] as const).toJSON();
     * type MyString = SchemaType<typeof schema>; // 'a' | 'b'
     *
     * @param [options] - optional
     * @param [options.id] - $id property of schema
     * @param [options.openApi30=false] - Use syntax complaint with OpenAPI 3.0.
     * @param [options.schema=false] - Include `$schema` keyword for draft 2020-12.
     * @param [options.definitionsPath] - `$ref` prefix for defined schemas (see `define`).
     * Defaults to `#/$defs/`, which embeds the definitions in `$defs`,
     * or `#/components/schemas/` for OpenAPI 3.0. Other paths are not embedded, see `components()`.
     * @returns serializable JSON Schema
     */
    public toJSON(options: ToJsonParams & { openApi30: true }): OpenApi30JsonSchema<T['type']>;
    /**
     * @inheritdoc
     */
    public toJSON(options?: ToJsonParams): JsonSchema<T['type']>;
    /**
     * @inheritdoc
     */
    public toJSON({
        definitionsPath,
        id,
        openApi30 = false,
        schema = false,
    }: ToJsonParams = {}): JsonSchema<T['type']> {
        const definitions = createDefinitions({ openApi30, definitionsPath });
        const base = copyJson(this.getChildSchema<T['type']>({ openApi30, definitions }));
        // `$defs` only resolve from the root of this document, which OpenAPI 3.0 does not support.
        // Other paths (e.g. `#/components/schemas/`) are placed by the caller, see `components()`.
        if (!openApi30 && definitions.schemas.size > 0 && definitions.path === DEFS_PATH) {
            base.$defs = sortedDefinitions(definitions);
        }
        if (!openApi30) {
            if (id !== undefined) {
                base.$id = id;
            }
            if (schema) {
                base.$schema = 'https://json-schema.org/draft/2020-12/schema';
            }
        }
        return base;
    }

    /**
     * Set the `title` of the schema.
     * Use `null` to effectively unset.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.1}
     *
     * @param this - this instance
     * @param title - title property
     * @returns cloned schema
     */
    public title(this: this, title: string | null): this {
        return this.clone({ title });
    }

    /**
     * Set the `description` of the schema.
     * Use `null` to effectively unset.
     *
     * While multiline may be supported, whitespace itself is not trimmed.
     * Refer to a library like [dedent](https://www.npmjs.com/package/dedent) for this functionality.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.1}
     *
     * @param this - this instance
     * @param description - description property
     * @returns cloned schema
     */
    public description(this: this, description: string | null): this {
        return this.clone({ description });
    }

    /**
     * Set the `default` of the schema.
     * Omit parameter to unset.
     *
     * Application of the `default` value is implementation-specific, so does not alter typings.
     * Overwrites existing default.
     *
     * Default is not type checked against future settings, so it is possible to set a valid
     * default that becomes invalid with more restrictions.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.2}
     *
     * @param this - this instance
     * @param [val] - default value of schema
     * @returns cloned schema
     */
    public default(this: this, val?: T['type']): this {
        return this.clone({ default: val });
    }

    /**
     * Set the `deprecated` of the schema.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.3}
     *
     * @param this - this instance
     * @param isDeprecated - deprecated property
     * @returns cloned schema
     */
    public deprecated(this: this, isDeprecated: boolean): this {
        return this.clone({ deprecated: isDeprecated });
    }

    /**
     * Append an example literal to the schema.
     *
     * Convenience method for calling `examples([example])`.
     *
     * @param this - this instance
     * @param example - example literal
     * @returns cloned schema
     */
    public example(this: this, example: T['type']): this {
        return this.examples([example]);
    }

    /**
     * Append multiple example values to the schema.
     *
     * While the example is type-checked, it is not asserted against the schema.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.5}
     *
     * @param this - this instance
     * @param examples - example literal array
     * @returns cloned schema
     */
    public examples(this: this, examples: readonly T['type'][]): this {
        return this.clone({
            [examplesSym]: [...this.#examples, ...examples],
        });
    }

    /**
     * Set the schema as `readOnly`.
     *
     * Has no impact on validation (or typings), but as a hint that attempts to modify may be rejected/ignored.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.4}
     *
     * @param this - this instance
     * @param isReadOnly - read only property
     * @returns cloned schema
     */
    public readOnly(this: this, isReadOnly: boolean): this {
        return this.clone({ readOnly: isReadOnly });
    }

    /**
     * Set the schema as `writeOnly`.
     *
     * Has no impact on validation (or typings), but as a hint that data may be omitted when retrieved from authority.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.4}
     *
     * @param this - this instance
     * @param isWriteOnly - write only property
     * @returns cloned schema
     */
    public writeOnly(this: this, isWriteOnly: boolean): this {
        return this.clone({ writeOnly: isWriteOnly });
    }

    /**
     * Append custom metadata to schema.
     * JSON Schema keywords are forbidden (except `$comment`), as they would change what the schema accepts.
     *
     * Besides ensuring no overlap with reserved words, no content
     * validation or type inference occurs. All values are returned unaltered, regardless
     * of generation parameters.
     *
     * Useful to append metadata for implementation specific needs, such as (but not exclusive to)
     * [OpenAPI's `x-` prefix](https://swagger.io/specification/#specification-extensions) or self-implementing
     * [custom keywords](https://json-schema.org/understanding-json-schema/reference/schema.html#id6).
     *
     * This method _may_ be used for self-implement missing features
     * but such usage may be disabled at any time (via implementation).
     *
     * @param this - this instance
     * @param meta - custom metadata
     * @returns cloned schema
     * @throws {Error} when reserved word is used as keyword
     */
    public metadata<K extends string, V>(
        this: this,
        ...meta: (K & ReservedWords extends never
            ? unknown[]
            : [
                  `Error: "${K & ReservedWords}" is a JSON Schema keyword. Set it with its own method, or use another key.`,
              ]) &
            ([K, V] | [Record<K, V>])
    ): this {
        const entries = meta.length === 1 ? Object.entries(meta[0]) : [meta];
        for (const [key] of entries) {
            if (reservedWords.has(key)) {
                throw new Error(
                    `Illegal use of reserved word: "${key}" is a JSON Schema keyword, which metadata must not set. Set it with its own method, or use another key (e.g. "x-${key}").`
                );
            }
        }
        return this.clone({
            [metadataSym]: { ...this.#metadata, ...Object.fromEntries(entries) },
        });
    }

    /**
     * Reference schema via `$ref`.
     * Path to ref must be provided, and is not validated.
     *
     * Any "edits" to the resulting object are merged into the `$ref` object.
     *
     * The `$ref` object is expected to be the value of the schema called with `toJSON()`.
     *
     * Note that this syntax is valid in OpenApi 3.0, but behavior is _generally_
     * expected to ignore any sibling properties.
     * Actual implementation is up to user (many `$ref` parsers will merge objects).
     *
     * Keywords beside a `$ref` only add to it. Dropping one the referenced schema has (e.g. `partial()` drops `required`)
     * can't be written there, so serializing throws.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/structuring.html#ref}
     *
     * @param this - this instance
     * @param path - $ref path property
     * @returns cloned schema
     */
    public ref(this: this, path: string): this {
        return this.clone({
            [refSym]: {
                path,
                name: null,
                schema: this,
            },
        });
    }

    /**
     * Make this schema a reusable definition.
     *
     * Wherever it is used, it is emitted as a `$ref` to the definition, and `toJSON()` includes the definition in `$defs`.
     * So a reference never points at a missing definition.
     *
     * Schemas derived from it keep the reference when they only add annotations (e.g. `description`)
     * or make it nullable. Any other change (e.g. `omit`, extra constraints) is emitted inline instead,
     * as it is no longer the same schema.
     *
     * Two different schemas defined with the same name fail to serialize, as does a name OpenAPI 3.0 doesn't allow for a
     * component (anything but letters, digits, `.`, `-` and `_`) when serializing for it.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/structuring#defs}
     *
     * @param this - this instance
     * @param name - name of the definition, e.g. `User`
     * @returns cloned schema
     */
    public define(this: this, name: string): this {
        return this.clone({
            [refSym]: {
                name,
                path: null,
                schema: this,
            },
        });
    }

    /**
     * Explicitly cast schema.
     *
     * Use with caution as any types are not enforced and
     * no more type-specific extensions are possible.
     *
     * Convenience method for tacking on custom symbols or attributes
     * that vary by implementation/usage.
     *
     * @returns typed schema
     */
    // eslint-disable-next-line @typescript-eslint/prefer-return-this-type -- Returns this instance, typed as another schema
    public cast<NewT extends T['type']>(): AbstractSchema<SchemaGenerics<NewT>> {
        return this satisfies AbstractSchema<SchemaGenerics<NewT>>;
    }

    /**
     * A dictionary of "default" values for a schema. Only need to include
     * those that are omitted from a schema when at a certain value, and that JSON Schema has a value for: a cleared
     * `maxLength` or `title` has none.
     *
     * e.g. StringSchema omits `minLength` when set to `0`.
     *
     * Used by `$ref` to ensure defaulted properties are not mistakenly overwritten
     * by the referenced schema.
     *
     * Child classes SHOULD extend this response when implementing default-able properties.
     *
     * @returns map of property name -> default value.
     */
    protected static getDefaultValues(params: SerializationParams): Record<string, unknown>;
    protected static getDefaultValues(): Record<string, unknown> {
        return {
            deprecated: false,
            nullable: false,
            readOnly: false,
            writeOnly: false,
        };
    }

    /**
     * Add a definition a schema emits besides its own JSON, as {@link define} does for the schema itself.
     * For schemas that bring their own definitions, such as an imported document's.
     *
     * @param definitions - definitions collector
     * @param name - name to define it under
     * @param schema - schema emitted under that name
     * @param params - serialization params
     * @throws {Error} when a different schema is already defined with `name`, or OpenAPI 3.0 doesn't allow the name
     */
    protected static registerDefinition(
        definitions: Definitions,
        name: string,
        schema: AbstractSchema<SchemaGenerics<any>>,
        params: SerializationParams
    ): void {
        AbstractSchema.#registerDefinition(definitions, name, schema, {
            openApi30: params.openApi30,
            definitions,
        });
    }

    /**
     * Append an `allOf` restriction on schema.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/combining.html#allof}
     *
     * @param schema - all of schema must be valid
     * @returns cloned schema
     */
    protected allOf(schema: never): unknown {
        return this.clone({
            [allOfSym]: [...this.#allOf, schema],
        });
    }

    /**
     * Define a `anyOf` restriction on schema.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/combining.html#anyof}
     *
     * @param schemas - any of schema must be valid
     * @returns cloned schema
     */
    protected anyOf(schemas: readonly never[]): unknown {
        return this.clone({
            [anyOfSym]: [...this.#anyOf, [...schemas]],
        });
    }

    /**
     * Apply conditional schemas.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/conditionals.html#if-then-else}
     *
     * @param schema - "if" schema property
     * @param conditionals - "then" + "else" schemas, at least one is required.
     * @returns cloned schema
     */
    protected if(schema: never, conditionals: ConditionalResult<never>): unknown {
        return this.clone({
            [conditionalsSym]: [
                ...this.#conditionals,
                {
                    if: schema,
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Typed `never` so subclasses can narrow it, but either may be missing
                    then: conditionals.then ?? null,
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Typed `never` so subclasses can narrow it, but either may be missing
                    else: conditionals.else ?? null,
                },
            ],
        });
    }

    /**
     * A schema definition that would render the schema invalid.
     *
     * Does not alter types, as the closest TypeScript equivalent `Exclude`
     * doesn't actually ensure excluded types.
     *
     * ```ts
     * type NotReallyExcluded = Exclude<{ abc: string; efg?: number }, { abc: 123 }>;
     * const shouldBeInvalid: NotReallyExcluded = { abc: 123 };
     * ```
     *
     * Schemas that support `nullable()` may exclude `null` if appropriate.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/combining.html#not}
     *
     * @param schema - schema to validate against
     * @returns cloned schema
     */
    protected not(schema: never): unknown {
        return this.clone({
            [notSym]: [...this.#nots, schema],
        });
    }

    /**
     * Set schema as `nullable`.
     * Allowing `type=null` as well as existing type.
     *
     * @returns cloned schema
     */
    protected nullable(): unknown {
        return this.clone({
            [nullableSym]: true,
        });
    }

    /**
     * Define a `oneOf` restriction on schema.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/combining.html#oneof}
     *
     * @param schemas - one of schema must be valid
     * @param [options] - optional
     * @param [options.discriminator] - property whose value tells the schemas apart
     * @returns cloned schema
     */
    protected oneOf(
        schemas: readonly never[],
        { discriminator = null }: { discriminator?: string | null } = {}
    ): unknown {
        return this.clone({
            [oneOfSym]: [...this.#oneOf, { schemas: [...schemas], discriminator }],
        });
    }

    /**
     * Whether the schema accepts `null` by itself, before its compositions (`allOf`, `not`, ...) apply:
     * `true` or `false` when known, `null` when Juniper can't tell (a custom schema).
     * A typed schema (e.g. `stringSchema()`) only accepts `null` once made `nullable()`.
     *
     * Child classes SHOULD override when they accept `null` without `nullable()`.
     *
     * @returns whether `null` is accepted, or `null` when unknown
     */
    protected acceptsNull(): boolean | null {
        return this.#nullable;
    }

    /**
     * Whether the schema has a keyword that OpenAPI 3.0 lacks and Juniper can't rewrite exactly, so its 3.0 form accepts
     * more. Only its own keywords: see {@link getSubschemas} for the schemas inside it.
     *
     * Child classes SHOULD override when they drop or widen a keyword for OpenAPI 3.0.
     *
     * @returns whether the OpenAPI 3.0 form accepts more
     */
    // eslint-disable-next-line @typescript-eslint/class-methods-use-this -- Subclasses answer from their keywords
    protected isWiderInOpenApi30(): boolean {
        return false;
    }

    /**
     * Every schema this one is made of, directly.
     *
     * Child classes MUST extend this response with the schemas they hold.
     *
     * @returns schemas inside this one
     */
    protected getSubschemas(): readonly AbstractSchema<SchemaGenerics<any>>[] {
        const recursive = this.#ref?.recursive?.schema;
        return [
            ...this.#allOf,
            ...this.#anyOf.flat(),
            ...this.#conditionals.flatMap(condition =>
                [condition.if, condition.then, condition.else].filter(schema => schema !== null)
            ),
            ...this.#nots,
            ...this.#oneOf.flatMap(({ schemas }) => schemas),
            ...(recursive ? [recursive] : []),
        ];
    }

    /**
     * Instance method to call static method (using constructor for inheritance).
     *
     * @param this - this instance
     * @param params - serialization params
     * @returns JSON Schema
     */
    protected getChildSchema<T2>(
        this: AbstractSchema<SchemaGenerics<T2>>,
        params: SerializationParams
    ): JsonSchema<T2> {
        return AbstractSchema.#getChildSchema.bind(this.constructor)(this, params);
    }

    /**
     * Returns default constructor params for child class.
     *
     * Child classes SHOULD implement, and MUST extend response from `super.getCloneParams()`.
     * If no extra parameters are used, do not need to implement.
     *
     * @returns schema params based on instance
     */
    protected getCloneParams(): Required<SchemaParams<T['type']>> & T['params'] {
        return {
            default: this.#default,
            deprecated: this.#deprecated,
            description: this.#description,
            readOnly: this.#readOnly,
            title: this.#title,
            writeOnly: this.#writeOnly,
            [allOfSym]: [...this.#allOf],
            [anyOfSym]: [...this.#anyOf],
            [conditionalsSym]: [...this.#conditionals],
            [examplesSym]: [...this.#examples],
            [metadataSym]: { ...this.#metadata },
            [notSym]: [...this.#nots],
            [nullableSym]: this.#nullable,
            [oneOfSym]: [...this.#oneOf],
            [refSym]: this.#ref,
        };
    }

    /**
     * Params that combine the compositions (`allOf`, `anyOf`, `if`, `not`, `oneOf`) of this schema and `schema`.
     * Pass to `clone()`.
     *
     * @param schema - schema whose compositions are appended
     * @param allOf - additional `allOf` schemas
     * @returns partial schema params
     */
    protected getMergedCompositionParams(
        schema: AbstractSchema<SchemaGenerics<any>>,
        allOf: readonly AbstractSchema<SchemaGenerics<any>>[]
    ): Partial<SchemaParams<T['type']>> {
        return {
            [allOfSym]: [...this.#allOf, ...schema.#allOf, ...allOf],
            [anyOfSym]: [...this.#anyOf, ...schema.#anyOf],
            [conditionalsSym]: [...this.#conditionals, ...schema.#conditionals],
            [notSym]: [...this.#nots, ...schema.#nots],
            [oneOfSym]: [...this.#oneOf, ...schema.#oneOf],
        };
    }

    /**
     * Creates a new instance of this schema class,
     * with parameters to set attributes to same as this instance.
     *
     * Override existing values via the `overrideParams`.
     *
     * Child classes MUST NOT override.
     *
     * @param overrideParams - override constructor params
     * @returns schema params
     */
    protected clone(overrideParams: Partial<T['params']>): this {
        return (this.constructor as typeof AbstractSchema).create({
            ...this.getCloneParams(),
            ...overrideParams,
        }) as this;
    }

    /**
     * Generate JSON Schema for this data type.
     *
     * Child classes SHOULD override and extend value of `super.toSchema()`.
     * If no extra schema data is added, do not need to implement.
     *
     * @param params - serialization params
     * @returns JSON Schema
     */
    protected toSchema(params: SerializationParams): JsonSchema<SchemaType<this>> {
        const base: JsonSchema<SchemaType<this>> = { ...this.#metadata };

        const isNullable = this.#getNullable(params);
        const schemaType = this.#getSchemaType(params);
        // `null` itself is already nullable, so `null` is not repeated in its `type`
        const isNullAdded = isNullable && schemaType !== 'null';

        if (schemaType) {
            if (params.composition && !this.#ref) {
                if (params.composition.type !== schemaType) {
                    if (isNullAdded) {
                        if (params.openApi30) {
                            base.type = schemaType;
                            base.nullable = true;
                        } else {
                            base.type = [schemaType, 'null'];
                        }
                    } else {
                        base.type = schemaType;
                    }
                } else if (!isNullable && params.composition.nullable) {
                    base.type = schemaType;
                }
            } else if (isNullAdded) {
                if (params.openApi30) {
                    base.type = schemaType;
                    base.nullable = true;
                } else {
                    base.type = [schemaType, 'null'];
                }
            } else {
                base.type = schemaType;
            }
        }

        if (this.#title !== null) {
            base.title = this.#title;
        }

        if (this.#default !== undefined) {
            base.default = this.#default;
        }

        if (this.#description !== null) {
            base.description = this.#description;
        }

        if (this.#examples.length > 0) {
            if (params.openApi30) {
                base.example = this.#examples[0];
            } else {
                base.examples = this.#examples;
            }
        }

        if (this.#deprecated) {
            base.deprecated = this.#deprecated;
        }

        if (this.#readOnly) {
            base.readOnly = this.#readOnly;
        }

        if (this.#writeOnly) {
            base.writeOnly = this.#writeOnly;
        }

        const compositionParams = {
            ...params,
            composition: {
                type: schemaType,
                nullable: isNullable,
            },
        };

        if (this.#allOf.length > 0) {
            base.allOf = this.#allOf.map(schema => schema.getChildSchema(compositionParams));
        }

        // OpenAPI 3.0 output may accept more than the schema, never less. A subschema that accepts more makes its `not`
        // accept less, so what negates one is left out
        const isExact = (schema: AbstractSchema<SchemaGenerics<unknown>>): boolean =>
            !params.openApi30 || schema.#isExactInOpenApi30();

        const [conditional, ...conditionals] = params.openApi30
            ? this.#conditionals.flatMap(condition => {
                  const conditions: JsonSchema<T['type']>[] = [];
                  const ifSchema = condition.if.getChildSchema(compositionParams);
                  // https://json-schema.org/understanding-json-schema/reference/conditionals.html#implication
                  if (condition.then && isExact(condition.if)) {
                      conditions.push({
                          anyOf: [
                              { not: ifSchema },
                              condition.then.getChildSchema(compositionParams),
                          ],
                      });
                  }
                  if (condition.else) {
                      conditions.push({
                          anyOf: [ifSchema, condition.else.getChildSchema(compositionParams)],
                      });
                  }
                  return conditions;
              })
            : this.#conditionals.map(condition => {
                  const mergeSchema: JsonSchema<T['type']> = {
                      if: condition.if.getChildSchema(compositionParams),
                  };
                  if (condition.then) {
                      // This `then` keyword can make an object appear like a "Promise".
                      // So always wrap in `allOf` rather than top level to prevent accidental `await`.
                      mergeSchema.then = condition.then.getChildSchema(compositionParams);
                  }
                  if (condition.else) {
                      mergeSchema.else = condition.else.getChildSchema(compositionParams);
                  }
                  return mergeSchema;
              });
        if (conditional?.then) {
            mergeAllOf(base, [conditional, ...conditionals], params);
        } else {
            Object.assign(base, conditional);
            mergeAllOf(base, conditionals, params);
        }

        // A `not` of `null` is redundant once `type` excludes null
        const [not, ...nots] = this.#nots
            .filter(
                schema =>
                    (!schemaType || isNullable || schema.schemaType !== 'null') && isExact(schema)
            )
            .map(schema => ({
                not: schema.getChildSchema(compositionParams),
            }));
        Object.assign(base, not);
        mergeAllOf(base, nots, params);

        // A branch that accepts more could match beside another, which `oneOf` rejects but `anyOf` doesn't
        const oneOfGroups = this.#oneOf.filter(
            group => !params.openApi30 || AbstractSchema.#isOneOfExact(group)
        );
        const widenedGroups = this.#oneOf.filter(group => !oneOfGroups.includes(group));
        const [anyOf, ...anyOfs] = [
            ...this.#anyOf,
            ...widenedGroups.map(({ schemas }) => schemas),
        ].map(schemas => schemas.map(schema => schema.getChildSchema(compositionParams)));
        if (anyOf) {
            const extraAnyOfs = base.anyOf ? [anyOf, ...anyOfs] : anyOfs;
            base.anyOf ??= anyOf;
            mergeAllOf(
                base,
                extraAnyOfs.map(o => ({ anyOf: o })),
                params
            );
        }

        const [oneOf, ...oneOfs] = oneOfGroups.map(({ schemas, discriminator }) => {
            const json: JsonSchema<T['type']> = {
                oneOf: schemas.map(schema => schema.getChildSchema(compositionParams)),
            };
            if (discriminator !== null) {
                json.discriminator = { propertyName: discriminator };
            }
            return json;
        });
        Object.assign(base, oneOf);
        mergeAllOf(base, oneOfs, params);

        return base;
    }

    /**
     * Method to get JSON schema of a internal property (e.g. array item).
     *
     * Child classes MUST NOT override.
     *
     * @param schema - juniper schema
     * @param params - serialization params (stripped of composition context)
     * @param params.openApi30 - open API 3.0 compliant
     * @returns JSON Schema
     */
    protected static getSchema<T2>(
        schema: AbstractSchema<SchemaGenerics<T2>>,
        { openApi30, definitions }: SerializationParams
    ): JsonSchema<T2> {
        return AbstractSchema.#getChildSchema.bind(this.constructor)(schema, {
            openApi30,
            definitions,
        });
    }

    /**
     * Method to get JSON schema of a child property (e.g. schema within `if`).
     *
     * Child classes MUST NOT override.
     *
     * @param schema - juniper schema
     * @param params - serialization params
     * @returns JSON Schema
     */
    static #getChildSchema<T2>(
        schema: AbstractSchema<SchemaGenerics<T2>>,
        params: SerializationParams
    ): JsonSchema<T2> {
        if (typeof schema.#ref?.name === 'string' && !schema.#ref.recursive && params.definitions) {
            return AbstractSchema.#getCachedReference(schema, params, params.definitions);
        }
        const baseSchema = schema.toSchema(params);
        if (!schema.#ref) {
            return baseSchema;
        }

        if (schema.#ref.recursive) {
            const refParams: SerializationParams = {
                openApi30: params.openApi30,
                definitions: params.definitions,
            };
            const definitions = params.definitions!;
            AbstractSchema.#registerDefinition(
                definitions,
                schema.#ref.name,
                schema.#ref.recursive.schema!,
                refParams
            );
            const $ref = definitionRef(definitions.path, schema.#ref.name);
            const annotations: JsonSchema<T2> = {};
            for (const [key, value] of Object.entries(baseSchema)) {
                if (annotationKeywords.has(key)) {
                    annotations[key] = value;
                }
            }
            return schema.#nullable
                ? AbstractSchema.#nullableRef($ref, annotations, params.openApi30)
                : { ...annotations, $ref };
        }

        return AbstractSchema.#getReference(schema, baseSchema, params);
    }

    /**
     * Serialize a reference to a definition (see {@link #getReference}), cached for the rest of the serialization.
     *
     * @param schema - juniper schema, a reference to a definition
     * @param params - serialization params
     * @param definitions - definitions collector
     * @returns JSON Schema
     */
    static #getCachedReference<T2>(
        schema: AbstractSchema<SchemaGenerics<T2>>,
        params: SerializationParams,
        definitions: Definitions
    ): JsonSchema<T2> {
        const key = params.composition
            ? JSON.stringify([params.composition.type, params.composition.nullable])
            : '';
        const cached = definitions.cache.get(schema)?.get(key);
        if (cached) {
            for (const [name, definitionSchema] of cached.uses) {
                AbstractSchema.#registerDefinition(definitions, name, definitionSchema, {
                    openApi30: params.openApi30,
                    definitions,
                });
            }
            return cached.json as JsonSchema<T2>;
        }

        const uses = new Map<string, AbstractSchema<SchemaGenerics<unknown>>>();
        definitions.uses.push(uses);
        let json: JsonSchema<T2>;
        try {
            json = AbstractSchema.#getReference(schema, schema.toSchema(params), params);
        } finally {
            definitions.uses.pop();
        }
        for (const [name, definitionSchema] of uses) {
            definitions.uses.at(-1)?.set(name, definitionSchema);
        }
        const cache = definitions.cache.get(schema) ?? new Map<string, CachedReference>();
        cache.set(key, { json, uses });
        definitions.cache.set(schema, cache);
        return json;
    }

    /**
     * Serialize a reference to another schema: a `.ref()` path, or a definition (`.define()`), as a `$ref`.
     * A definition is inlined instead when the schema changed what it accepts, or cleared an annotation, which the
     * definition would still have.
     *
     * @param schema - juniper schema, with a non-recursive reference
     * @param baseSchema - the schema serialized itself
     * @param params - serialization params
     * @returns JSON Schema
     * @throws {Error} when a schema with a `.ref()` path no longer has a keyword of the one it references
     */
    static #getReference<T2>(
        schema: AbstractSchema<SchemaGenerics<T2>>,
        baseSchema: JsonSchema<T2>,
        params: SerializationParams
    ): JsonSchema<T2> {
        const ref = schema.#ref as Exclude<
            SchemaRef<AbstractSchema<SchemaGenerics<T2>>>,
            { schema: null }
        >;
        const refParams: SerializationParams = {
            openApi30: params.openApi30,
            definitions: params.definitions,
        };

        const refSchema = AbstractSchema.#getReferenced(ref.schema, params);
        // From the schema's own class: `this` is not always a schema class (e.g. when called via `getSchema`)
        const defaultValues = (): Record<string, unknown> =>
            (schema.constructor as typeof AbstractSchema).getDefaultValues(params);
        const definitions = params.definitions;
        const refPath = ref.name === null ? ref.path : definitionRef(definitions!.path, ref.name);
        const { merged, dropped } = mergeRef<T2>({
            baseSchema,
            refSchema,
            refPath,
            defaultValues: defaultValues(),
        });
        const { $ref, ...differences } = merged;
        const annotations: JsonSchema<T2> = {};
        const constraints: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(differences)) {
            if (annotationKeywords.has(key)) {
                annotations[key] = value;
            } else {
                constraints[key] = value;
            }
        }
        const constraintKeys = Object.keys(constraints);
        // Only made nullable: `$ref` siblings must all match, so nullability wraps the reference instead.
        const isOnlyNullable =
            dropped.length === 0 &&
            constraintKeys.length === 1 &&
            (params.openApi30
                ? constraints.nullable === true
                : Array.isArray(constraints.type) &&
                  constraints.type.length === 2 &&
                  constraints.type[0] === refSchema.type &&
                  constraints.type[1] === 'null');

        if (ref.name === null) {
            if (dropped.length > 0) {
                const keywords = dropped.map(key => `"${key}"`).join(', ');
                throw new Error(
                    `Cannot drop ${keywords} from the schema at "${refPath}": keywords beside a $ref only add to it. Drop it before calling ref(), or reference a schema without it.`
                );
            }
            return isOnlyNullable
                ? AbstractSchema.#nullableRef(refPath, annotations, params.openApi30)
                : merged;
        }

        const { name } = ref;
        const definitionSchema = ref.schema;
        if (isOnlyNullable || constraintKeys.length + dropped.length === 0) {
            AbstractSchema.#registerDefinition(definitions!, name, definitionSchema, refParams);
            return isOnlyNullable
                ? AbstractSchema.#nullableRef(refPath, annotations, params.openApi30)
                : { ...annotations, $ref };
        }
        // No longer the definition.
        return baseSchema;
    }

    /**
     * Serialize a referenced schema to compare against. Never emitted, so the definitions it uses are collected
     * separately, and the result is not modified.
     *
     * @param schema - referenced juniper schema
     * @param params - serialization params
     * @returns JSON Schema
     */
    static #getReferenced<T2>(
        schema: AbstractSchema<SchemaGenerics<T2>>,
        params: SerializationParams
    ): JsonSchema<T2> {
        const definitions = params.definitions!;
        const cached = definitions.referenced.get(schema);
        if (cached) {
            return cached as JsonSchema<T2>;
        }
        definitions.uses.push(new Map());
        const json = schema.toSchema({
            openApi30: params.openApi30,
            definitions: { ...definitions, schemas: new Map(definitions.schemas) },
        });
        definitions.uses.pop();
        definitions.referenced.set(schema, json);
        return json;
    }

    /**
     * Add a definition to `definitions`, serializing it the first time it is used.
     *
     * @param definitions - definitions collector
     * @param name - key it is stored under, and referenced by after `definitions.path`
     * @param schema - schema serialized as the definition's JSON
     * @param params - serialization params
     * @throws {Error} when a different schema is already defined with `name`, or OpenAPI 3.0 doesn't allow the name
     */
    static #registerDefinition(
        definitions: Definitions,
        name: string,
        schema: AbstractSchema<SchemaGenerics<any>>,
        params: SerializationParams
    ): void {
        definitions.uses.at(-1)?.set(name, schema);
        const existing = definitions.schemas.get(name);
        if (!existing) {
            if (params.openApi30 && !openApiName.test(name)) {
                throw new Error(
                    `The definition name "${name}" is not allowed by OpenAPI 3.0, which takes letters, digits, ".", "-" and "_"`
                );
            }
            const definition: {
                schema: AbstractSchema<SchemaGenerics<unknown>>;
                json: JsonSchema<unknown> | null;
            } = {
                schema,
                json: null,
            };
            // Registered before serializing, so references back to this definition resolve to it.
            definitions.schemas.set(name, definition);
            definition.json = AbstractSchema.#getChildSchema(schema, params);
        } else if (existing.schema !== schema) {
            throw new Error(`Different schemas are defined with the same name: "${name}"`);
        }
    }

    /**
     * A nullable reference: the reference, or `null`. Keywords beside a `$ref` can only narrow what it accepts, and
     * OpenAPI 3.0 ignores them (as it does `nullable` with no `type` beside it), so `null` is a branch of its own.
     *
     * @param $ref - reference path
     * @param annotations - annotations to keep alongside
     * @param isOpenApi30 - OpenAPI 3.0 dialect
     * @returns JSON Schema
     */
    static #nullableRef<T2>(
        $ref: string,
        annotations: JsonSchema<T2>,
        isOpenApi30: boolean
    ): JsonSchema<T2> {
        return {
            ...annotations,
            anyOf: [{ $ref }, isOpenApi30 ? openApi30Null() : { type: 'null' }],
        };
    }

    /**
     * Whether `null` is added to the schema's `type` (or `nullable` for OpenAPI 3.0).
     *
     * If a schema is declared nullable, but conditions require non-null,
     * do not flag it as nullable (easier to read + optimization).
     * Keeping `null` in a schema's `type` never accepts more than its compositions allow, so it is kept when a part is
     * unknown (see {@link acceptsNull}).
     *
     * @param params - serialization params
     * @returns whether the schema may accept `null`
     */
    #getNullable(params: SerializationParams): boolean {
        return this.#getNullability(params).isPossible;
    }

    /**
     * Whether the schema may accept `null`, and whether it surely does. They differ when a part is unknown.
     *
     * A composition counts its parts that accept `null` (e.g. `nullSchema()` in an `anyOf`), whether or not they are
     * typed. `not` and `if` invert or branch on their schema, so need both answers. They are found together, as asking
     * for each on its own would double the work at every level of nesting.
     *
     * @param params - serialization params
     * @param [resolving] - recursive definitions being asked, as each contains itself
     * @returns both answers
     */
    #getNullability(
        params: SerializationParams,
        resolving: ReadonlySet<unknown> = new Set()
    ): Nullability {
        if (typeof params.composition?.type === 'string' && !params.composition.nullable) {
            const refSchema = this.#ref?.schema ?? null;
            return refSchema
                ? refSchema.#getNullability({ openApi30: params.openApi30 }, resolving)
                : { isPossible: false, isSure: false };
        }
        const recursive = this.#ref?.recursive;
        if (recursive && !this.#nullable) {
            return recursive.schema && !resolving.has(recursive)
                ? recursive.schema.#getNullability(
                      { openApi30: params.openApi30 },
                      new Set([...resolving, recursive])
                  )
                : { isPossible: true, isSure: false };
        }

        const accepts = this.acceptsNull();
        const all: Nullability[] = [{ isPossible: accepts ?? true, isSure: accepts ?? false }];
        const ask = (schema: AbstractSchema<SchemaGenerics<unknown>>): Nullability =>
            schema.#getNullability(params, resolving);

        for (const condition of this.#conditionals) {
            const whenIf = ask(condition.if);
            const skipped = { isPossible: true, isSure: true };
            const whenThen = condition.then ? ask(condition.then) : skipped;
            const whenElse = condition.else ? ask(condition.else) : skipped;
            if (whenIf.isPossible === whenIf.isSure) {
                all.push(whenIf.isPossible ? whenThen : whenElse);
            } else {
                // Unknown which branch `null` takes
                all.push({
                    isPossible: whenThen.isPossible || whenElse.isPossible,
                    isSure: whenThen.isSure && whenElse.isSure,
                });
            }
        }
        for (const not of this.#nots) {
            const { isPossible, isSure } = ask(not);
            all.push({ isPossible: !isSure, isSure: !isPossible });
        }
        for (const allOf of this.#allOf) {
            all.push(ask(allOf));
        }
        for (const schemas of this.#anyOf) {
            const branches = schemas.map(schema => ask(schema));
            all.push({
                isPossible: branches.some(({ isPossible }) => isPossible),
                isSure: branches.some(({ isSure }) => isSure),
            });
        }
        for (const { schemas } of this.#oneOf) {
            // `null` must match exactly one schema
            const branches = schemas.map(schema => ask(schema));
            const surely = branches.filter(({ isSure }) => isSure).length;
            const maybe = branches.filter(({ isPossible }) => isPossible).length;
            all.push({
                isPossible: surely <= 1 && maybe >= 1,
                isSure: surely === 1 && maybe === 1,
            });
        }

        return {
            isPossible: all.every(({ isPossible }) => isPossible),
            isSure: all.every(({ isSure }) => isSure),
        };
    }

    /**
     * Whether the OpenAPI 3.0 form of the schema accepts exactly what the schema does, rather than more.
     *
     * @param [seen] - schemas already checked, as a recursive schema contains itself
     * @returns whether neither the schema nor any inside it {@link isWiderInOpenApi30}
     */
    #isExactInOpenApi30(seen = new Set<AbstractSchema<SchemaGenerics<unknown>>>()): boolean {
        if (seen.has(this)) {
            return true;
        }
        seen.add(this);
        return (
            !this.isWiderInOpenApi30() &&
            this.getSubschemas().every(schema => schema.#isExactInOpenApi30(seen))
        );
    }

    /**
     * Whether no two branches of a `oneOf` match a value in OpenAPI 3.0 that only one matches otherwise: none of them
     * accepts more there, or those that do can't overlap another, by their discriminator or their `type`.
     *
     * @param group - `oneOf` branches and their discriminator
     * @returns whether `oneOf` can be kept
     */
    static #isOneOfExact({
        schemas,
        discriminator,
    }: OneOf<AbstractSchema<SchemaGenerics<any>>>): boolean {
        if (discriminator !== null) {
            return true;
        }
        const types = schemas.map(({ schemaType }) =>
            schemaType === 'integer' ? 'number' : schemaType
        );
        return schemas.every(
            (schema, i) =>
                schema.#isExactInOpenApi30() ||
                types.every((type, j) => i === j || (type !== undefined && type !== types[i]))
        );
    }

    /**
     * Check if schema is "optimizable" for integers.
     * Ignores non-numeric schemas (always false).
     *
     * Returns true when some compositional part of the schema (e.g. every schema of an anyOf)
     * is an integer thus forcing the entire schema to an integer implicitly.
     *
     * @param params - serialization params
     * @returns is optimizable
     */
    #canOptimizeInteger(params: SerializationParams): boolean {
        return (
            params.composition?.type === 'integer' ||
            this.#conditionals.some(
                predicate =>
                    (predicate.if.#getSchemaType(params) === 'integer' ||
                        (predicate.then !== null &&
                            predicate.then.#getSchemaType(params) === 'integer')) &&
                    predicate.else !== null &&
                    predicate.else.#getSchemaType(params) === 'integer'
            ) ||
            this.#allOf.some(allOf => allOf.#getSchemaType(params) === 'integer') ||
            this.#anyOf.some(
                anyOf =>
                    anyOf.length > 0 && anyOf.every(any => any.#getSchemaType(params) === 'integer')
            ) ||
            this.#oneOf.some(
                ({ schemas }) =>
                    schemas.length > 0 &&
                    schemas.every(one => one.#getSchemaType(params) === 'integer')
            )
        );
    }

    /**
     * Similar to `__getNullable`, if every condition of a `number` is an `integer`
     * then must be an `integer`.
     *
     * `integer` type may come with extra restrictions, so be conservative in type updating.
     *
     * Other types will be returned unchanged.
     *
     * @param params - serialization params
     * @returns `type` to emit: `integer` in place of `number` when the conditions allow, else the schema's own (`null`
     * for none)
     */
    #getSchemaType(params: SerializationParams): JsonSchemaType | null {
        const { schemaType } = this;

        if (
            schemaType === 'number' &&
            this.#canOptimizeInteger(params) &&
            // Ensure $ref (if exists) is also integer, or else this optimization is worse.
            (!this.#ref?.schema ||
                this.#ref.schema.#getSchemaType({
                    openApi30: params.openApi30,
                }) !== 'number')
        ) {
            return 'integer';
        }

        return schemaType ?? null;
    }

    static {
        collectDefinitions = (schemas, { definitionsPath, openApi30 = false }) => {
            const definitions = createDefinitions({
                openApi30,
                definitionsPath: definitionsPath ?? COMPONENTS_PATH,
            });
            // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Every `Schema` is an `AbstractSchema`: the interface is only its public type
            for (const schema of schemas as readonly AbstractSchema<SchemaGenerics<unknown>>[]) {
                AbstractSchema.#getChildSchema.bind(schema.constructor as typeof AbstractSchema)(
                    schema,
                    { openApi30, definitions }
                );
            }
            return sortedDefinitions(definitions);
        };
    }
}

/**
 * Whether `schema` is a Juniper schema instance.
 *
 * @param schema - value to check
 * @returns true when `schema` is a Juniper schema
 */
export const isSchema = <T>(schema: unknown): schema is Schema<T> =>
    schema instanceof AbstractSchema;

/**
 * Collect every definition (see `define`) used by `schemas`, keyed by name.
 *
 * For documents that keep definitions outside the schema, such as OpenAPI's `components.schemas`.
 * Serialize each schema with the same options, so their `$ref`s point here.
 *
 * @example
 * const spec = {
 *     components: { schemas: components([user, post], { openApi30: true }) },
 *     paths: { '/user': { get: { responses: { 200: { content: { 'application/json': {
 *         schema: user.toJSON({ openApi30: true }),
 *     } } } } } } },
 * };
 *
 * @param schemas - schemas whose definitions to collect. Defined schemas are included themselves.
 * @param [options] - optional
 * @param [options.openApi30] - serialize definitions for OpenAPI 3.0, referenced at `#/components/schemas/`
 * @param [options.definitionsPath] - `$ref` prefix, defaults to `#/components/schemas/`.
 * Pass the same value to `toJSON` for the schemas that use them (OpenAPI 3.0 does so by default).
 * @returns definitions by name
 * @throws {Error} when different schemas are defined with the same name
 */
export const components: {
    (
        schemas: readonly Schema<unknown>[],
        options: ComponentsParams & { openApi30: true }
    ): Record<string, OpenApi30JsonSchema<unknown>>;
    (
        schemas: readonly Schema<unknown>[],
        options?: ComponentsParams
    ): Record<string, JsonSchema<unknown>>;
} = (schemas: readonly Schema<unknown>[], options: ComponentsParams = {}) =>
    // With `openApi30`, the definitions are serialized as OpenAPI 3.0
    collectDefinitions(schemas, options) as Record<string, OpenApi30JsonSchema<unknown>>;
