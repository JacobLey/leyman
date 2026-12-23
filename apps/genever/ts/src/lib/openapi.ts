import type { Dialect } from './keywords.js';
import { GeneverInvalidSchemaError, GeneverUnsupportedError } from './errors.js';
import { isSchemaObject } from './read-keyword.js';

/**
 * Methods of a path item, each of which may hold an operation.
 */
export const methods = [
    'get',
    'put',
    'post',
    'delete',
    'options',
    'head',
    'patch',
    'trace',
] as const;

/**
 * Whether the input is an OpenAPI document rather than a schema, and which dialect its schemas use.
 *
 * A JSON Schema has no `openapi` keyword, so its presence marks a document.
 *
 * @param input - parsed input file
 * @returns dialect of the document's schemas, or `null` if the input is not an OpenAPI document
 * @throws {GeneverInvalidSchemaError} if the version is not one OpenAPI has, as of `openapi: 3.1` in YAML, a number
 * @throws {GeneverUnsupportedError} if the document is not OpenAPI 3.0 or 3.1
 */
export const openApiDialect = (input: unknown): Dialect | null => {
    if (!isSchemaObject(input) || input.openapi === undefined) {
        return null;
    }
    const version = input.openapi;
    if (typeof version !== 'string' || /^3(?:\.\d+)?$/v.test(version)) {
        throw new GeneverInvalidSchemaError(
            `openapi must be a version in quotes, such as "3.1.0", found ${JSON.stringify(version)}`,
            { pointer: '#/openapi' }
        );
    }
    if (version.startsWith('3.0.')) {
        return 'openapi-3.0';
    }
    if (version.startsWith('3.1.')) {
        return 'openapi-3.1';
    }
    throw new GeneverUnsupportedError(
        `Only OpenAPI 3.0 and 3.1 documents are supported, found "${version}"`,
        { pointer: '#/openapi' }
    );
};

/**
 * Dialect of an input's schemas, as {@link openApiDialect} reads it, for the input itself rather than a file it
 * references, which may be a Swagger document with a schema to refer to.
 *
 * @param input - parsed input file
 * @returns dialect of the document's schemas, or `null` if the input is a schema
 * @throws {GeneverInvalidSchemaError} if its `openapi` is not a version
 * @throws {GeneverUnsupportedError} if it is a Swagger document, or an OpenAPI version other than 3.0 and 3.1
 */
export const inputDialect = (input: unknown): Dialect | null => {
    if (
        isSchemaObject(input) &&
        (typeof input.swagger === 'string' || typeof input.swagger === 'number')
    ) {
        throw new GeneverUnsupportedError(
            'Swagger 2.0 documents are not supported: convert it to OpenAPI 3.0 or 3.1',
            { pointer: '#/swagger' }
        );
    }
    return openApiDialect(input);
};
