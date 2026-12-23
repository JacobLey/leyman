import type { Alias, Document, ErrorCode, Node, Scalar } from 'yaml';
import {
    isAlias,
    isMap,
    isNode,
    isPair,
    isScalar,
    isSeq,
    LineCounter,
    parseDocument,
    visit,
    YAMLParseError,
} from 'yaml';
import { GeneverInvalidSchemaError, GeneverUnsupportedError } from './errors.js';
import { openApiDialect } from './openapi.js';
import { childPointer } from './pointer.js';
import {
    inputSchemas,
    schemaArrayKeywords,
    schemaKeywords,
    schemaMapKeywords,
} from './resources.js';
import { visitEntries } from './visit-order.js';

/**
 * @import { YAMLError } from 'yaml'
 */

const yamlExtension = /\.ya?ml$/iv;

/**
 * Whether a file or URL is YAML, rather than JSON.
 *
 * @param uri - absolute URI
 * @param [contentType] - media type a server sent it as
 * @returns true for a `.yaml` or `.yml` path, or a YAML media type
 */
export const isYaml = (uri: string, contentType: string | null = null): boolean => {
    const { pathname } = new URL(uri);
    return yamlExtension.test(pathname) || (contentType !== null && /yaml/iv.test(contentType));
};

/**
 * Where a value is in the document.
 */
interface Location {
    /**
     * Whether the value is a schema, rather than a document, or a keyword's value.
     */
    readonly isSchema: boolean;
    /**
     * JSON Pointer to the value.
     */
    readonly pointer: string;
    /**
     * JSON Pointer to the schema resource the value is in: the nearest schema with an `$id`, or the root.
     */
    readonly resource: string;
}

/**
 * Keywords of a schema whose values are schemas, and whether each is a collection (array or map) of them.
 *
 * @param schema - schema object
 * @returns keywords, and whether each value is a collection
 */
const subschemaKeywords = (schema: Readonly<Record<string, unknown>>): Map<string, boolean> =>
    new Map([
        ...schemaKeywords.map(keyword => [keyword, false] as const),
        // `items` is a schema, or (in draft 7) an array of them
        ...schemaArrayKeywords.map(keyword => [keyword, Array.isArray(schema[keyword])] as const),
        ...schemaMapKeywords.map(keyword => [keyword, true] as const),
    ]);

/**
 * Where a child of a value is: its pointer, in the same resource.
 *
 * @param location - where the value is
 * @param key - key or index of the child
 * @param isSchema - whether the child is a schema
 * @returns where the child is
 */
const childLocation = (location: Location, key: number | string, isSchema: boolean): Location => ({
    isSchema,
    pointer: childPointer(location.pointer, key),
    resource: location.resource,
});

/**
 * A `$ref` to the schema an alias names, in place of the alias inside it.
 *
 * @param target - where the schema is
 * @param location - where the alias is
 * @returns `$ref` schema
 * @throws {GeneverInvalidSchemaError} if the alias, or the value it names, is not a schema
 * @throws {GeneverUnsupportedError} if there is another resource in between
 */
const aliasReference = (target: Location, location: Location): { $ref: string } => {
    if (!target.isSchema || !location.isSchema) {
        throw new GeneverInvalidSchemaError(
            'YAML alias contains itself, but only a schema can be recursive',
            { pointer: location.pointer }
        );
    }
    if (target.resource !== location.resource) {
        throw new GeneverUnsupportedError('YAML alias contains itself, with an $id in between', {
            pointer: location.pointer,
        });
    }
    // Pointers are already in their URI fragment form
    return { $ref: `#${target.pointer.slice(target.resource.length)}` };
};

/**
 * Copies a parsed YAML document as a JSON tree.
 *
 * An alias inside the schema it names (a recursive schema) becomes a `$ref` to that schema.
 * Any other value must have a JSON equivalent.
 */
class JsonTree {
    /**
     * Objects and arrays the value being copied is inside, and where each is.
     */
    readonly #ancestors = new Map<object, Location>();
    readonly #roots: ReadonlySet<string>;

    /**
     * @param roots - JSON Pointers of the document's schemas
     */
    public constructor(roots: readonly string[]) {
        this.#roots = new Set(roots);
    }

    /**
     * Copy a value.
     *
     * @param value - parsed YAML value
     * @param location - where the value is
     * @returns JSON copy of the value
     * @throws {GeneverInvalidSchemaError} if the value has no JSON equivalent
     * @throws {GeneverUnsupportedError} if a recursive schema contains another resource
     */
    public copy(value: unknown, location: Location): unknown {
        const { pointer } = location;
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new GeneverInvalidSchemaError(`YAML number ${value} has no JSON equivalent`, {
                pointer,
            });
        }
        if (typeof value !== 'object' || value === null) {
            return value;
        }
        const ancestor = this.#ancestors.get(value);
        if (ancestor) {
            return aliasReference(ancestor, location);
        }
        const located = Array.isArray(value)
            ? location
            : this.#locate(value as Readonly<Record<string, unknown>>, location);
        this.#ancestors.set(value, located);
        const copy = Array.isArray(value)
            ? value.map((item, i) => this.copy(item, childLocation(located, i, false)))
            : this.#copyObject(value as Readonly<Record<string, unknown>>, located);
        this.#ancestors.delete(value);
        return copy;
    }

    /**
     * Where an object is: a schema if it is in a schema location, or is one of the document's schemas,
     * and a resource of its own if it is a schema with an `$id`.
     *
     * @param object - object to locate
     * @param location - where it is in the document
     * @returns location of the object
     */
    #locate(object: Readonly<Record<string, unknown>>, location: Location): Location {
        const isSchema = location.isSchema || this.#roots.has(location.pointer);
        // Draft 7 names a plain anchor with `$id`, which is not a resource
        const isResource =
            isSchema && typeof object.$id === 'string' && !object.$id.startsWith('#');
        return {
            ...location,
            isSchema,
            resource: isResource ? location.pointer : location.resource,
        };
    }

    #copyObject(object: Readonly<Record<string, unknown>>, location: Location): unknown {
        const subschemas = location.isSchema
            ? subschemaKeywords(object)
            : new Map<string, boolean>();
        return Object.fromEntries(
            visitEntries(object, (key, child) => {
                const isCollection = subschemas.get(key);
                const keyLocation = childLocation(location, key, isCollection === false);
                return isCollection === true
                    ? this.#copyCollection(child, keyLocation)
                    : this.copy(child, keyLocation);
            })
        );
    }

    /**
     * Copy a keyword's array or map of schemas.
     *
     * @param value - value of the keyword
     * @param location - where the value is
     * @returns JSON copy of the value
     */
    #copyCollection(value: unknown, location: Location): unknown {
        if (typeof value !== 'object' || value === null || this.#ancestors.has(value)) {
            // Not a collection (which the schema is invalid for), or one inside itself
            return this.copy(value, location);
        }
        this.#ancestors.set(value, location);
        const copy = Array.isArray(value)
            ? value.map((member: unknown, i) => this.copy(member, childLocation(location, i, true)))
            : Object.fromEntries(
                  visitEntries(value as Readonly<Record<string, unknown>>, (key, member) =>
                      this.copy(member, childLocation(location, key, true))
                  )
              );
        this.#ancestors.delete(value);
        return copy;
    }
}

const mergeKey = '<<';

/**
 * An error at a node that `yaml` can't convert, which it throws only once the document is converted, without a
 * position.
 *
 * @param node - node to report
 * @param code - kind of error
 * @param problem - what is wrong with it, before its position
 * @param lineCounter - line starts of the text
 * @returns error at the node
 */
const nodeError = (
    node: Node,
    code: ErrorCode,
    problem: string,
    lineCounter: LineCounter
): YAMLParseError => {
    // The parser sets every node's range
    const [start, end] = node.range!;
    const { line, col } = lineCounter.linePos(start);
    const error = new YAMLParseError(
        [start, end],
        code,
        `${problem} at line ${line}, column ${col}`
    );
    error.linePos = [lineCounter.linePos(start), lineCounter.linePos(end)];
    return error;
};

/**
 * The node an alias names.
 *
 * @param alias - alias to resolve
 * @param document - parsed document
 * @param lineCounter - line starts of the text
 * @returns named node
 * @throws {YAMLParseError} if it has no anchor before it
 */
const resolveAlias = (alias: Alias, document: Document, lineCounter: LineCounter): Node => {
    const target = alias.resolve(document);
    if (!target) {
        throw nodeError(
            alias,
            'BAD_ALIAS',
            `Alias *${alias.source} has no anchor &${alias.source} before it`,
            lineCounter
        );
    }
    return target;
};

/**
 * The node a merge key's value, or a member of it, stands for.
 *
 * @param source - value or member
 * @param document - parsed document
 * @param lineCounter - line starts of the text
 * @returns the node, with an alias resolved
 * @throws {YAMLParseError} if it is an alias with no anchor before it, or inside the map it names
 */
const resolveMergeSource = (
    source: unknown,
    document: Document,
    lineCounter: LineCounter
): unknown => {
    if (!isAlias(source)) {
        return source;
    }
    const target = resolveAlias(source, document, lineCounter);
    // An anchor is before its aliases, so an alias is inside its map if it starts before the map ends
    if (source.range![0] < target.range![1]) {
        throw nodeError(
            source,
            'BAD_ALIAS',
            `Merge key's alias *${source.source} is inside the map &${source.source} it merges`,
            lineCounter
        );
    }
    return target;
};

/**
 * Check a merge key can be merged: its value is a map, or a sequence of maps, and any of those can be aliases.
 *
 * @param key - key to report a missing value at
 * @param value - what it merges
 * @param document - parsed document
 * @param lineCounter - line starts of the text
 * @throws {YAMLParseError} at the first source that can't be merged
 */
const checkMerge = (
    key: Scalar,
    value: unknown,
    document: Document,
    lineCounter: LineCounter
): void => {
    const resolved = resolveMergeSource(value, document, lineCounter);
    const sources = isSeq(resolved) ? resolved.items : [value];
    for (const source of sources) {
        if (!isMap(resolveMergeSource(source, document, lineCounter))) {
            throw nodeError(
                // An explicit key can have no value at all
                isNode(source) ? source : key,
                'BAD_COLLECTION_TYPE',
                'Merge key can only merge a map or a sequence of maps',
                lineCounter
            );
        }
    }
};

/**
 * Check each alias and merge key can be expanded. See {@link resolveAlias} and {@link checkMerge}.
 *
 * @param document - parsed document
 * @param lineCounter - line starts of the text
 * @throws {YAMLParseError} at the first that can't be expanded
 */
const checkAliases = (document: Document, lineCounter: LineCounter): void => {
    visit(document, (_key, node) => {
        if (isAlias(node)) {
            resolveAlias(node, document, lineCounter);
        }
        // With `stringKeys`, a merge key is the string `<<`, and only unquoted
        if (
            isPair(node) &&
            isScalar(node.key) &&
            node.key.type === 'PLAIN' &&
            node.key.value === mergeKey
        ) {
            checkMerge(node.key, node.value, document, lineCounter);
        }
    });
};

/**
 * Parse a YAML 1.2 document's syntax, for {@link yamlToJson}, keeping where each node is in the text.
 *
 * Tags other than the core schema's (e.g. `!!binary`), keys that aren't strings, duplicate keys, an alias with no
 * anchor before it, and a merge key (`<<`) that merges a map into itself or something other than maps are errors.
 *
 * @param text - YAML source
 * @returns parsed document, with each node's `range`
 * @throws {YAMLError} if the text isn't YAML, or uses a feature JSON doesn't have
 */
export const parseYamlDocument = (text: string): Document => {
    const lineCounter = new LineCounter();
    const document = parseDocument(text, {
        lineCounter,
        merge: true,
        resolveKnownTags: false,
        schema: 'core',
        stringKeys: true,
    });
    const [problem] = [...document.errors, ...document.warnings];
    if (problem) {
        throw problem;
    }
    checkAliases(document, lineCounter);
    return document;
};

/**
 * The value of a document from {@link parseYamlDocument}, with only the values JSON has.
 *
 * Aliases are expanded, and merge keys (`<<`) merged. An alias inside the schema it names, a recursive
 * schema, becomes a `$ref` to that schema.
 *
 * @param document - parsed document
 * @returns parsed value
 * @throws {GeneverInvalidSchemaError} if a value has no JSON equivalent
 * @throws {GeneverUnsupportedError} if its aliases expand to too much, as in a document made to exhaust memory
 * @throws {GeneverUnsupportedError} if a recursive schema contains another resource
 * @throws {GeneverUnsupportedError} if the document is an unsupported OpenAPI version
 */
export const yamlToJson = (document: Document): unknown => {
    let parsed: unknown;
    try {
        parsed = document.toJS();
    } catch (error) {
        // Every alias has an anchor, so what's left is `yaml`'s limit on how far aliases of aliases multiply:
        // https://eemeli.org/yaml/#tojs-options
        throw new GeneverUnsupportedError("YAML can't be expanded into JSON", {
            cause: error,
            pointer: '#',
        });
    }
    const roots = inputSchemas(parsed, openApiDialect(parsed) !== null).map(
        ({ pointer }) => pointer
    );
    const tree = new JsonTree(roots);
    return tree.copy(parsed, { isSchema: false, pointer: '#', resource: '#' });
};

/**
 * Parse a YAML 1.2 document, with only the values JSON has: {@link parseYamlDocument}, then {@link yamlToJson}.
 *
 * @param text - YAML source
 * @returns parsed document
 * @throws {YAMLError} if the text isn't YAML, or uses a feature JSON doesn't have
 * @throws {GeneverInvalidSchemaError} if a value has no JSON equivalent
 * @throws {GeneverUnsupportedError} if a recursive schema contains another resource
 * @throws {GeneverUnsupportedError} if the document is an unsupported OpenAPI version
 */
export const parseYaml = (text: string): unknown => yamlToJson(parseYamlDocument(text));

/**
 * Parse a JSON or YAML document.
 *
 * @param text - document source
 * @param isYamlText - whether the text is YAML
 * @returns parsed document
 * @throws {SyntaxError | YAMLError} if the text can't be parsed
 * @throws {GeneverInvalidSchemaError} if a YAML value has no JSON equivalent
 */
export const parseText = (text: string, isYamlText: boolean): unknown =>
    // A byte order mark isn't JSON, but some editors write one: https://datatracker.ietf.org/doc/html/rfc8259#section-8.1
    isYamlText ? parseYaml(text) : JSON.parse(text.replace(/^\u{FEFF}/v, ''));
