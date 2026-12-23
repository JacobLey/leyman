import type { SchemaGenerics, SchemaParams, SerializationParams } from '#internal/lib/schema.js';
import type { JsonSchema, SchemaType } from '#internal/lib/types.js';
import { AbstractSchema } from '#internal/lib/schema.js';
import { copyJson } from '#internal/lib/utils.js';

interface EnumParams<T> extends SchemaParams<T> {
    enum?: readonly T[];
}

interface EnumGenerics<T> extends SchemaGenerics<T> {
    params: EnumParams<T>;
}

/**
 * Schema for defining enum types.
 *
 * Values written in place keep their literal types: `['a', 'b']` is typed `'a' | 'b'`. A variable must be declared `as
 * const`, or its type is already widened to `string[]`.
 *
 * @example
 * const schema = EnumSchema.create({ enum: [1, 2] }).enum(3);
 *
 * @template T
 */
export class EnumSchema<const T = never> extends AbstractSchema<EnumGenerics<T>> {
    readonly #enum: readonly T[];

    /**
     * Enums aren't conditional.
     */
    declare public allOf: never;

    /**
     * Enums aren't conditional.
     */
    declare public anyOf: never;

    /**
     * Enums aren't conditional.
     */
    declare public if: never;

    /**
     * Enums aren't conditional.
     */
    declare public not: never;

    /**
     * Not applicable. Include `null` in the enum, or use `mergeSchema().anyOf([enumSchema(...), nullSchema()])`.
     */
    declare public nullable: never;

    /**
     * Enums aren't conditional.
     */
    declare public oneOf: never;

    /**
     * @override
     */
    public constructor(options: EnumParams<T> = {}) {
        super(options);
        this.#enum = copyJson(options.enum ?? []);
    }

    /**
     * Create a new instance of EnumSchema.
     *
     * @param [options] - optional
     * @param [options.enum] - initial enum values
     * @param [options.title] - Add title to schema
     * @param [options.description] - Add description to schema
     * @param [options.deprecated] - flag schema as deprecated
     * @param [options.readOnly] - value should not be modified
     * @param [options.writeOnly] - value should be hidden
     * @returns new enum schema
     */
    public static override create<const T = never>(
        this: void,
        options?: EnumParams<T>
    ): EnumSchema<T> {
        return new EnumSchema(options);
    }

    /**
     * Append a possible `enum` value to the schema.
     *
     * Convenience method for calling `enums([val])`.
     *
     * @param this - this instance
     * @param val - enum literal
     * @returns cloned schema
     */
    public enum<const EVal>(this: this, val: EVal): EnumSchema<EVal | T> {
        return this.enums([val]);
    }

    /**
     * Append multiple possible `enum` values to the schema.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.1.2}
     *
     * @param this - this instance
     * @param enums - enum literal array
     * @returns cloned schema
     */
    public enums<const EVal>(this: this, enums: readonly EVal[]): EnumSchema<EVal | T> {
        return this.clone({
            enum: [...this.#enum, ...enums] as T[],
        });
    }

    /**
     * @override
     */
    protected override getCloneParams(): Required<EnumParams<T>> {
        return {
            ...super.getCloneParams(),
            enum: [...this.#enum],
        };
    }

    /**
     * @override
     */
    protected override acceptsNull(): boolean {
        return this.#enum.includes(null as T);
    }

    /**
     * @override
     */
    protected override toSchema(params: SerializationParams): JsonSchema<SchemaType<this>> {
        const base = super.toSchema(params);

        const enums = [...new Set(this.#enum)];

        if (enums.length === 1 && !params.openApi30) {
            base.const = enums[0];
        } else if (enums.length === 0) {
            // Validators and OpenAPI 3.0 require at least one `enum` value, so match nothing like `neverSchema()`
            base.not = {};
        } else {
            base.enum = enums;
        }

        return base;
    }
}
