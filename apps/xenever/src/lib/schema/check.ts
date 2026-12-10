import type { Namespaces } from '#internal/lib/simple/builtins.js';
import { XeneverInvalidSchemaError } from '#internal/lib/errors.js';
import { ncNamePattern } from '#internal/lib/simple/names.js';

/**
 * Path to a property of the construct at `path`, as a JSON Pointer into the schema value (`/` is the root).
 *
 * @param path - path to the construct
 * @param key - its property or index
 * @returns path to the property
 */
export const childPath = (path: string, key: number | string): string =>
    `${path === '/' ? '' : path}/${key}`;

/**
 * Throws that the schema value is invalid.
 *
 * @param message - what is wrong
 * @param path - path to the construct
 * @throws {XeneverInvalidSchemaError} always
 */
export const invalidSchema = (message: string, path: string): never => {
    throw new XeneverInvalidSchemaError(message, { path });
};

/**
 * A schema value that breaks a rule of xenever's value shape rather than of XML Schema: two names that would
 * share a key, or two same-named elements of one content model whose values would be read differently. It is
 * an invalid schema value when written by hand, where `key` resolves it; the XSD importer, which sets no keys,
 * reports it as unsupported.
 */
// eslint-disable-next-line unicorn/custom-error-definition -- Users of a hand-written schema value see it as its base class, so it keeps that `name`
export class ShapeConflictError extends XeneverInvalidSchemaError {}

/**
 * Throws that the schema value breaks a rule of xenever's value shape (see {@link ShapeConflictError}).
 *
 * @param message - what is wrong
 * @param path - path to the construct
 * @throws {ShapeConflictError} always
 */
export const shapeConflict = (message: string, path: string): never => {
    throw new ShapeConflictError(message, { path });
};

/**
 * Checks that a schema construct is an object with only known properties: a misspelled option would
 * otherwise be ignored without a word.
 *
 * @param value - the construct
 * @param allowed - its known properties
 * @param path - path to it
 * @returns the construct, as a record
 * @throws {XeneverInvalidSchemaError} when it isn't an object, or has an unknown property
 */
export const checkObject = (
    value: unknown,
    allowed: readonly string[],
    path: string
): Readonly<Record<string, unknown>> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        invalidSchema('Expected an object', path);
    }
    const record = value as Readonly<Record<string, unknown>>;
    for (const key of Object.keys(record)) {
        if (!allowed.includes(key)) {
            invalidSchema(`Unknown property \`${key}\``, path);
        }
    }
    return record;
};

/**
 * Lists the properties of an object, to accept any of them.
 *
 * @param value - an object, or something else
 * @returns its properties, none when it isn't an object
 */
export const propertiesOf = (value: unknown): readonly string[] =>
    typeof value === 'object' && value !== null ? Object.keys(value) : [];

/**
 * Checks that a property, when present, is a non-negative integer.
 *
 * @param value - the property
 * @param path - path to it
 * @param minimum - smallest allowed value
 * @returns the integer, or `undefined` when absent
 * @throws {XeneverInvalidSchemaError} when it isn't an integer of at least `minimum`
 */
export const checkInteger = (value: unknown, path: string, minimum = 0): number | undefined => {
    if (value !== undefined && !(Number.isSafeInteger(value) && (value as number) >= minimum)) {
        invalidSchema(`Expected an integer of at least ${minimum}`, path);
    }
    return value as number | undefined;
};

/**
 * Checks that a property, when present, is a string.
 *
 * @param value - the property
 * @param path - path to it
 * @returns the string, or `undefined` when absent
 * @throws {XeneverInvalidSchemaError} when it isn't a string
 */
export const checkString = (value: unknown, path: string): string | undefined => {
    if (value !== undefined && typeof value !== 'string') {
        invalidSchema('Expected a string', path);
    }
    return value as string | undefined;
};

/**
 * Checks that a property, when present, is a boolean.
 *
 * @param value - the property
 * @param path - path to it
 * @returns the boolean, `false` when absent
 * @throws {XeneverInvalidSchemaError} when it isn't a boolean
 */
export const isFlagged = (value: unknown, path: string): boolean => {
    if (value !== undefined && typeof value !== 'boolean') {
        invalidSchema('Expected a boolean', path);
    }
    return value === true;
};

/**
 * Checks that a property is an array.
 *
 * @param value - the property
 * @param path - path to it
 * @returns it, as an array
 * @throws {XeneverInvalidSchemaError} when it isn't an array
 */
export const checkArray = (value: unknown, path: string): readonly unknown[] => {
    if (!Array.isArray(value)) {
        invalidSchema('Expected an array', path);
    }
    return value as readonly unknown[];
};

/**
 * Checks a local name.
 *
 * @param value - the `name` property
 * @param path - path to the declaration
 * @returns it, checked
 * @throws {XeneverInvalidSchemaError} when it isn't an NCName
 */
export const checkName = (value: unknown, path: string): string => {
    if (typeof value !== 'string' || !ncNamePattern.test(value)) {
        invalidSchema(`Name ${JSON.stringify(value)} is not an NCName`, childPath(path, 'name'));
    }
    return value as string;
};

/**
 * Checks a namespace name.
 *
 * @param value - the `namespace` property
 * @param path - path to the declaration
 * @returns the namespace name, `null` when absent
 * @throws {XeneverInvalidSchemaError} when it is empty: no namespace is written by leaving it out
 */
export const checkNamespace = (value: unknown, path: string): string | null => {
    const namespacePath = childPath(path, 'namespace');
    const namespace = checkString(value, namespacePath);
    if (namespace === '') {
        invalidSchema(
            'A namespace name must not be empty; leave it out for no namespace',
            namespacePath
        );
    }
    return namespace ?? null;
};

/**
 * Checks a `namespaces` property, the prefixes a value written in the schema may use: a declaration's
 * `default` and `fixed`, or a simple type's `enumeration`.
 *
 * @param value - the `namespaces` property
 * @param path - path to it
 * @returns prefix to namespace name, the default namespace under `''`; empty when absent
 * @throws {XeneverInvalidSchemaError} when it isn't an object binding NCNames (or `''`) to namespace names
 */
export const checkNamespaceBindings = (value: unknown, path: string): Namespaces => {
    if (value === undefined) {
        return new Map();
    }
    // Any prefix is a property; only the values are checked.
    const namespaces = checkObject(value, propertiesOf(value), path);
    for (const [prefix, namespace] of Object.entries(namespaces)) {
        if (
            typeof namespace !== 'string' ||
            namespace === '' ||
            (prefix !== '' && !ncNamePattern.test(prefix))
        ) {
            invalidSchema(
                "Expected an NCName prefix, or `''` for the default namespace, bound to a namespace name",
                childPath(path, prefix)
            );
        }
    }
    return new Map(Object.entries(namespaces as Readonly<Record<string, string>>));
};
