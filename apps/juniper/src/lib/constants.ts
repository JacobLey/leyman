/**
 * "Reasonable" shorthand for largest possible integer.
 *
 * Actual value = 1.7976931348623157e+308 but that is unnecessarily long serialization
 * for values that _shouldn't_ reasonably achieve that value (e.g. string length).
 */
export const maxInt = 1e308;

/**
 * A schema of only `null`, in OpenAPI 3.0. It has no `null` type, and `nullable: true` only adds `null` to a `type`
 * in the same schema (https://spec.openapis.org/oas/v3.0.3#schemaNullable), having no effect without one. A schema
 * with no `type` already allows `null`
 * (https://github.com/OAI/OpenAPI-Specification/blob/main/proposals/2019-10-31-Clarify-Nullable.md), so an `enum`
 * of only `null` is enough.
 *
 * @returns a new copy, as serialized schemas may be modified after
 */
export const openApi30Null = (): { enum: [null] } => ({ enum: [null] });
