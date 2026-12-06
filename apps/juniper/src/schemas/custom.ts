import type { SchemaGenerics } from '#internal/lib/schema.js';
import type {
    JsonSchema,
    OpenApi30JsonSchema,
    SchemaType,
    ToJsonParams,
} from '#internal/lib/types.js';
import { AbstractSchema } from '#internal/lib/schema.js';
import { copyJson } from '#internal/lib/utils.js';

/**
 * "Schema" for importing your own custom JSON Schema document.
 *
 * __Any schema or typing is not validated__
 *
 * Useful for times when a schema document is controlled elsewhere, or gradual
 * adoption of Juniper.
 *
 * The provided schema is copied, both when created and in `toJSON()`, so changes to either don't reach the other.
 *
 * The schema is inserted as is, wherever it is used. A `$ref` in it is therefore resolved against the document it ends
 * up in: `#` is that document's root, and `#/$defs/User` one of Juniper's definitions (which may be what you want).
 * To nest a document that references itself, use `standardSchema` or `importedSchema`, which rewrite its references.
 *
 * @template T
 */
export class CustomSchema<T> extends AbstractSchema<SchemaGenerics<T>> {
    readonly #schema: unknown;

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
     */
    public constructor(options: Record<string, unknown> = {}) {
        super();
        this.#schema = copyJson(options);
    }

    /**
     * Create a new instance of CustomSchema.
     *
     * @param [schema] - raw JSON Schema
     * @returns new custom schema
     */
    public static override create<T>(
        this: void,
        schema?: Record<string, unknown>
    ): CustomSchema<T> {
        return new CustomSchema(schema);
    }

    /**
     * Ignores options, as schema is defined internally. With `openApi30: true`, it is typed as
     * OpenAPI 3.0 output, so the given schema must be valid OpenAPI 3.0.
     *
     * @param this - this instance
     * @param options - ignored
     * @returns serializable JSON Schema
     */
    public override toJSON(
        this: this,
        options: ToJsonParams & { openApi30: true }
    ): OpenApi30JsonSchema<SchemaType<this>>;
    /**
     * @inheritdoc
     */
    public override toJSON(this: this, options?: ToJsonParams): JsonSchema<SchemaType<this>>;
    /**
     * @inheritdoc
     */
    public override toJSON(this: this): JsonSchema<SchemaType<this>> {
        return copyJson(this.toSchema());
    }

    /**
     * Juniper doesn't interpret the given schema, so it can't tell.
     *
     * @override
     */
    protected override acceptsNull(): null {
        return null;
    }

    /**
     * Every method that would return a changed copy is typed `never`, as the schema is emitted as it is. Called anyway
     * (through a cast), it throws here rather than build a schema without the given JSON.
     *
     * @override
     * @throws {Error} always
     */
    protected override getCloneParams(): never {
        throw new Error(
            "A custom schema can't be changed: only toJSON(), cast() and ['~standard'] apply to it"
        );
    }

    /**
     * @override
     */
    protected override toSchema(): JsonSchema<SchemaType<this>> {
        return { ...(this.#schema as JsonSchema<SchemaType<this>>) };
    }
}
