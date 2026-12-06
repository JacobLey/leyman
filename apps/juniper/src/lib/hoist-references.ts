import { subschemaKeywords, subschemaListKeywords, subschemaMapKeywords } from './draft-07.js';
import { copyJson, definitionRef } from './utils.js';

/**
 * The dialects an imported document is hoisted for. Draft-07 is converted from draft 2020-12 afterwards.
 */
export type ImportTarget = 'draft-2020-12' | 'openapi-3.0';

/**
 * The base URI of a document without an `$id`. The specification leaves it to the implementation
 * (https://json-schema.org/draft/2020-12/json-schema-core#section-9.1.1): relative `$id`s and `$ref`s only have to
 * resolve against the same thing, so they meet.
 */
const rootBase = 'https://juniper.invalid/';

const draft202012 = 'https://json-schema.org/draft/2020-12/schema';

/**
 * Keywords whose meaning depends on where the schema is evaluated from, so a hoisted schema can't keep it.
 */
const unsupportedKeywords = [
    '$dynamicAnchor',
    '$dynamicRef',
    '$recursiveAnchor',
    '$recursiveRef',
    '$vocabulary',
];

/**
 * Keywords that must hold a string, which is read as a URI or a name.
 */
const identifierKeywords = ['$anchor', '$id', '$ref'];

/**
 * Keywords left out of the result: identifiers no reference uses anymore, and the definitions, since every
 * referenced one is hoisted.
 */
const removedKeywords = new Set(['$anchor', '$defs', '$id', '$schema', 'definitions']);

/**
 * Keywords holding schemas by name. `definitions` is where older dialects, and Zod's `openapi-3.0` output, keep `$defs`.
 */
const mapKeywords = new Set([...subschemaMapKeywords, 'definitions']);

/**
 * The only keywords whose values are taken as instance data rather than schemas, so a `$ref` key inside them is data
 * too. Every other keyword that isn't followed is searched, extension keywords included.
 */
const dataKeywords = new Set(['const', 'default', 'enum', 'example', 'examples']);

/**
 * Keywords that hold a reference, or depend on where a schema is evaluated from, so they can't be left in a part of
 * the document that isn't followed.
 */
const referenceKeywords = ['$ref', ...unsupportedKeywords];

/**
 * Where in a value a reference keyword is, if anywhere.
 *
 * @param value - keyword value
 * @param path - path of the value, as unescaped segments
 * @returns path of the first object with a reference keyword, and that keyword, or `undefined`
 */
const findReference = (
    value: unknown,
    path: readonly string[]
): readonly [path: readonly string[], keyword: string] | undefined => {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        const keyword = referenceKeywords.find(key => Object.hasOwn(value, key));
        if (keyword !== undefined) {
            return [path, keyword];
        }
    }
    for (const [key, child] of Object.entries(value)) {
        const found = findReference(child, [...path, key]);
        if (found) {
            return found;
        }
    }
    return undefined;
};

/**
 * Names OpenAPI 3.0 allows in `components.schemas`
 * (https://spec.openapis.org/oas/v3.0.3#components-object).
 */
const openApiName = /^[\w\-.]+$/v;

/**
 * A schema in the document.
 */
interface Located {
    readonly node: boolean | Readonly<Record<string, unknown>>;
    /**
     * Path from the document's root, as unescaped JSON Pointer segments.
     */
    readonly segments: readonly string[];
    /**
     * Base URI its `$ref` resolves against, its own `$id` applied.
     */
    readonly base: string;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * JSON Pointer of a path in the document, written as a URI fragment for reading: escaped per RFC 6901 §3, but not
 * percent-encoded. The root is `#`.
 *
 * @param segments - unescaped path segments
 * @returns e.g. `#/$defs/a~1b`
 */
const toPointer = (segments: readonly string[]): string =>
    ['#', ...segments.map(segment => segment.replaceAll('~', '~0').replaceAll('/', '~1'))].join(
        '/'
    );

/**
 * A definition is serialized as an object, so a boolean schema is written as the object that accepts the same.
 *
 * @param schema - schema to define
 * @returns the schema, or for a boolean the object that accepts the same
 */
const toObjectSchema = (schema: boolean | Record<string, unknown>): Record<string, unknown> => {
    if (typeof schema === 'object') {
        return schema;
    }
    return schema ? {} : { not: {} };
};

/**
 * Split a document into definitions that hold no reference into each other's insides, so it can be nested in another
 * document.
 *
 * Every `$ref` is resolved the way a validator does
 * (https://json-schema.org/draft/2020-12/json-schema-core#section-8.2): against the base URI of the schema it sits
 * in, which an `$id` sets, then by its fragment, a JSON Pointer within that resource or an `$anchor`'s name. Each
 * schema a reference points at becomes a definition of its own, leaving a reference in its place, and every `$ref`
 * is rewritten to the definition. `$id`, `$anchor`, `$schema`, `$defs` and `definitions` are then left out, as nothing
 * refers to them anymore.
 *
 * The root is named `name`, a schema at `/$defs/x` (or `/definitions/x`) `name.x`, and any other `name.` followed by
 * its path joined by dots.
 *
 * A fragment is resolved both as written and percent-decoded (when it is validly encoded), and must locate one schema.
 * The specification has it percent-decoded (https://www.rfc-editor.org/rfc/rfc6901#section-6), but Zod writes
 * definition names into `$ref` without percent-encoding them (`#/$defs/50%`, `#/$defs/a%20b` for the id `a%20b`).
 * When both readings locate a schema and they differ (ids `a b` and `a%20b`), the reference is ambiguous and fails.
 *
 * Only the subschemas of draft 2020-12 keywords (and `definitions`) are followed. A reference anywhere else, such as
 * under draft-07's `dependencies`, an extension keyword or a `discriminator`'s `mapping`, fails rather than being left
 * to break, as do `$dynamicRef` and the other keywords that can't be hoisted. Only `const`, `default`, `enum`,
 * `example` and `examples` count as data, so they are not searched. The document is not modified.
 *
 * @param document - JSON Schema document
 * @param name - name of the root definition
 * @param target - dialect of the document
 * @returns given the `$ref` prefix of definitions, the definitions by name. The root's is first.
 * @throws {Error} naming the pointer, when something can't be hoisted safely
 */
export const hoistReferences = (
    document: Readonly<Record<string, unknown>>,
    name: string,
    target: ImportTarget
): ((definitionsPath: string) => Map<string, Record<string, unknown>>) => {
    const fail = (message: string): Error => new Error(`Imported schema "${name}": ${message}`);

    // Every schema, resource (`$id`) and anchor, by pointer
    const located = new Map<string, Located>();
    const resources = new Map<string, string>([[rootBase, toPointer([])]]);
    const anchors = new Map<string, string>();
    const references: string[] = [];

    const claim = (
        identifiers: Map<string, string>,
        identifier: string,
        pointer: string,
        description: string
    ): void => {
        const existing = identifiers.get(identifier);
        if (existing !== undefined) {
            throw fail(`${description} at "${pointer}" is already used at "${existing}"`);
        }
        identifiers.set(identifier, pointer);
    };

    const index = (node: unknown, segments: readonly string[], inherited: string): void => {
        const pointer = toPointer(segments);
        if (typeof node === 'boolean') {
            located.set(pointer, { node, segments, base: inherited });
            return;
        }
        if (!isObject(node)) {
            throw fail(`"${pointer}" is not a schema`);
        }
        for (const keyword of unsupportedKeywords) {
            if (Object.hasOwn(node, keyword)) {
                throw fail(`"${keyword}" at "${pointer}" is not supported`);
            }
        }
        for (const keyword of identifierKeywords) {
            if (Object.hasOwn(node, keyword) && typeof node[keyword] !== 'string') {
                throw fail(`"${keyword}" at "${pointer}" is not a string`);
            }
        }
        if (
            Object.hasOwn(node, '$schema') &&
            (target === 'openapi-3.0' || node.$schema !== draft202012)
        ) {
            throw fail(
                `"$schema": "${String(node.$schema)}" at "${pointer}" is not the "${target}" dialect`
            );
        }
        let base = inherited;
        if (Object.hasOwn(node, '$id')) {
            const id = node.$id as string;
            const url = URL.parse(id, inherited);
            // An empty fragment is allowed (https://json-schema.org/draft/2020-12/json-schema-core#section-8.2.1)
            if (url?.hash !== '') {
                throw fail(`"$id": "${id}" at "${pointer}" is not a URI without a fragment`);
            }
            url.hash = '';
            base = url.href;
            claim(resources, base, pointer, `"$id": "${id}"`);
        }
        if (Object.hasOwn(node, '$anchor')) {
            const anchor = node.$anchor as string;
            claim(anchors, `${base}#${anchor}`, pointer, `"$anchor": "${anchor}"`);
        }
        located.set(pointer, { node, segments, base });
        if (Object.hasOwn(node, '$ref')) {
            references.push(pointer);
        }
        for (const [keyword, value] of Object.entries(node)) {
            const path = [...segments, keyword];
            if (subschemaKeywords.has(keyword)) {
                index(value, path, base);
            } else if (subschemaListKeywords.has(keyword)) {
                if (!Array.isArray(value)) {
                    throw fail(`"${toPointer(path)}" is not a list of schemas`);
                }
                for (const [i, child] of value.entries()) {
                    index(child, [...path, String(i)], base);
                }
            } else if (mapKeywords.has(keyword)) {
                if (!isObject(value)) {
                    throw fail(`"${toPointer(path)}" is not schemas by name`);
                }
                for (const [key, child] of Object.entries(value)) {
                    index(child, [...path, key], base);
                }
            } else if (!dataKeywords.has(keyword)) {
                // A reference this doesn't follow would be emitted as written, and break once nested
                const found =
                    keyword === 'discriminator' &&
                    isObject(value) &&
                    Object.hasOwn(value, 'mapping')
                        ? ([path, 'mapping'] as const)
                        : findReference(value, path);
                if (found) {
                    const [foundPath, foundKeyword] = found;
                    throw fail(
                        `"${foundKeyword}" at "${toPointer(foundPath)}" is inside "${keyword}", which is not a keyword whose schemas are followed`
                    );
                }
            }
        }
    };
    index(document, [], rootBase);

    /**
     * Find the schema a fragment of a resource refers to.
     *
     * @param resourceUri - URI of the resource, which anchors are named in
     * @param resource - JSON Pointer of the resource in the document
     * @param fragment - URI fragment, without `#`
     * @returns pointer of the schema, or `undefined` when no schema is there
     */
    const locate = (
        resourceUri: string,
        resource: string,
        fragment: string
    ): string | undefined => {
        let pointer: string | undefined;
        if (fragment === '') {
            pointer = resource;
        } else if (fragment.startsWith('/')) {
            pointer = toPointer([
                ...located.get(resource)!.segments,
                ...fragment
                    .slice(1)
                    .split('/')
                    .map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~')),
            ]);
        } else {
            pointer = anchors.get(`${resourceUri}#${fragment}`);
        }
        return pointer !== undefined && located.has(pointer) ? pointer : undefined;
    };

    /**
     * Find the schema a `$ref` refers to.
     *
     * @param ref - `$ref` value
     * @param base - base URI of the schema it sits in
     * @param pointer - where the `$ref` is, for errors
     * @returns pointer of the schema
     * @throws {Error} when it refers to no schema, or to two
     */
    const resolve = (ref: string, base: string, pointer: string): string => {
        const unresolved = (): Error =>
            fail(`"$ref": "${ref}" at "${pointer}" does not resolve to a schema in the document`);
        const [uri, ...fragments] = ref.split('#');
        // A URL parser can't resolve an empty reference against a base with an opaque path, such as a URN
        // (https://url.spec.whatwg.org/#no-scheme-state), though it is the base itself
        const url = uri === '' ? URL.parse(base) : URL.parse(uri!, base);
        const resource = url === null ? undefined : resources.get(url.href);
        if (resource === undefined) {
            throw unresolved();
        }
        const fragment = fragments.join('#');
        const readings = [fragment];
        try {
            readings.push(decodeURIComponent(fragment));
        } catch {
            // Not validly percent-encoded (a lone `%`), so it can only be read as written
        }
        const [resolved, other] = new Set(
            readings
                .map(reading => locate(url!.href, resource, reading))
                .filter(candidate => candidate !== undefined)
        );
        if (resolved === undefined) {
            throw unresolved();
        }
        if (other !== undefined) {
            throw fail(
                `"$ref": "${ref}" at "${pointer}" is ambiguous: as written it refers to "${resolved}", percent-decoded to "${other}"`
            );
        }
        return resolved;
    };

    // Names of the schemas to hoist, by pointer. The root is always one.
    const names = new Map<string, string>();
    const pointersByName = new Map<string, string>();
    const nameOf = (pointer: string): string => {
        const existing = names.get(pointer);
        if (existing !== undefined) {
            return existing;
        }
        const { segments } = located.get(pointer)!;
        const [keyword, key] = segments;
        const path =
            segments.length === 2 && (keyword === '$defs' || keyword === 'definitions')
                ? [key]
                : segments;
        const definitionName = [name, ...path].join('.');
        claim(
            pointersByName,
            definitionName,
            pointer,
            `The name "${definitionName}" for the schema`
        );
        if (target === 'openapi-3.0' && !openApiName.test(definitionName)) {
            throw fail(
                `The name "${definitionName}" for the schema at "${pointer}" is not allowed by OpenAPI 3.0, which takes letters, digits, ".", "-" and "_"`
            );
        }
        names.set(pointer, definitionName);
        return definitionName;
    };
    nameOf(toPointer([]));

    const referenced = new Map<string, string>();
    for (const pointer of references) {
        const { node, base } = located.get(pointer)!;
        const ref = (node as Readonly<Record<string, unknown>>).$ref as string;
        referenced.set(pointer, nameOf(resolve(ref, base, pointer)));
    }

    // Objects whose `$ref` is set once the definitions path is known
    const holders: { holder: Record<string, unknown>; definitionName: string }[] = [];
    const reference = (
        holder: Record<string, unknown>,
        definitionName: string
    ): Record<string, unknown> => {
        // Set now to keep the keyword's position
        holder.$ref = null;
        holders.push({ holder, definitionName });
        return holder;
    };

    /**
     * Copy a schema without what hoisting removes, its references pointing at definitions.
     *
     * @param pointer - where the schema is in the document
     * @param isDefinition - whether this is the definition's own copy, rather than a use of the schema
     * @returns a reference to its definition when it has one (and this isn't it), or the copy
     */
    const copy = (pointer: string, isDefinition: boolean): boolean | Record<string, unknown> => {
        const definitionName = names.get(pointer);
        if (definitionName !== undefined && !isDefinition) {
            return reference({}, definitionName);
        }
        const { node, segments } = located.get(pointer)!;
        if (typeof node === 'boolean') {
            return node;
        }
        const output: Record<string, unknown> = {};
        const child = (...path: string[]): unknown =>
            copy(toPointer([...segments, ...path]), false);
        for (const [keyword, value] of Object.entries(node)) {
            if (removedKeywords.has(keyword)) {
                continue;
            }
            if (keyword === '$ref') {
                reference(output, referenced.get(pointer)!);
            } else if (subschemaKeywords.has(keyword)) {
                output[keyword] = child(keyword);
            } else if (subschemaListKeywords.has(keyword)) {
                output[keyword] = (value as unknown[]).map((_, i) => child(keyword, String(i)));
            } else if (mapKeywords.has(keyword)) {
                output[keyword] = Object.fromEntries(
                    Object.keys(value as object).map(key => [key, child(keyword, key)])
                );
            } else {
                output[keyword] = value;
            }
        }
        return output;
    };

    const definitions = names
        .entries()
        .map(
            ([pointer, definitionName]) =>
                [definitionName, toObjectSchema(copy(pointer, true))] as const
        )
        .toArray();

    return definitionsPath => {
        for (const { holder, definitionName } of holders) {
            holder.$ref = definitionRef(definitionsPath, definitionName);
        }
        return new Map(copyJson(definitions));
    };
};
