/**
 * JSON Schema documents as other libraries emit them, captured so tests don't depend on a library's version.
 * `imported.spec.ts` checks the Zod and TypeBox ones against the installed libraries.
 */

type Document = Record<string, unknown>;

/**
 * What a Standard JSON Schema source returns for each target Juniper asks for.
 */
export type StandardDocuments = Record<'draft-2020-12' | 'openapi-3.0', Document>;

const draft202012 = 'https://json-schema.org/draft/2020-12/schema';

const category = {
    type: 'object',
    properties: {
        name: { type: 'string' },
        children: { type: 'array', items: { $ref: '#' } },
    },
    required: ['name', 'children'],
};

const nestedCategory = (defs: string): Document => ({
    type: 'object',
    properties: {
        top: { $ref: `#/${defs}/__schema0` },
        other: { $ref: `#/${defs}/__schema0` },
    },
    required: ['top', 'other'],
    [defs]: {
        __schema0: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                children: { type: 'array', items: { $ref: `#/${defs}/__schema0` } },
            },
            required: ['name', 'children'],
        },
    },
});

const reused = (defs: string): Document => ({
    type: 'object',
    properties: {
        a: { $ref: `#/${defs}/__schema0` },
        b: { $ref: `#/${defs}/__schema0` },
    },
    required: ['a', 'b'],
    [defs]: { __schema0: { type: 'string', minLength: 3 } },
});

const user = {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
};

const team = (defs: string): Document => ({
    type: 'object',
    properties: {
        owner: { $ref: `#/${defs}/User` },
        members: { type: 'array', items: { $ref: `#/${defs}/User` } },
    },
    required: ['owner', 'members'],
    [defs]: { User: user },
});

const oddNames = (defs: string): Document => ({
    type: 'object',
    properties: {
        a: { $ref: `#/${defs}/My Type` },
        b: { $ref: `#/${defs}/50%` },
        c: { $ref: `#/${defs}/ü.x` },
        d: { $ref: `#/${defs}/a~1b~0c` },
    },
    required: ['a', 'b', 'c', 'd'],
    [defs]: {
        'My Type': { type: 'string' },
        '50%': { type: 'number' },
        'ü.x': { type: 'boolean' },
        'a/b~c': { type: 'string', maxLength: 5 },
    },
});

/**
 * Zod 4.6.7, from `~standard.jsonSchema.input({ target })`.
 */
export const zod = {
    // A schema that contains itself
    recursiveRoot: {
        'draft-2020-12': { $schema: draft202012, ...category },
        'openapi-3.0': category,
    },
    // The same recursive schema, used twice inside another
    recursive: {
        'draft-2020-12': { $schema: draft202012, ...nestedCategory('$defs') },
        'openapi-3.0': nestedCategory('definitions'),
    },
    // One schema used twice, with `libraryOptions: { reused: 'ref' }`
    reused: {
        'draft-2020-12': { $schema: draft202012, ...reused('$defs') },
        'openapi-3.0': reused('definitions'),
    },
    // `.meta({ id: 'User' })` on the schema itself
    metaRoot: {
        'draft-2020-12': { $schema: draft202012, $ref: '#/$defs/User', $defs: { User: user } },
        'openapi-3.0': { $ref: '#/definitions/User', definitions: { User: user } },
    },
    // `.meta({ id: 'User' })` on a schema used inside another
    metaInner: {
        'draft-2020-12': { $schema: draft202012, ...team('$defs') },
        'openapi-3.0': team('definitions'),
    },
    // Ids that a `$ref` should percent-encode, which Zod does not
    oddNames: {
        'draft-2020-12': { $schema: draft202012, ...oddNames('$defs') },
        'openapi-3.0': oddNames('definitions'),
    },
} satisfies Record<string, StandardDocuments>;

const numberNode = {
    type: 'object',
    required: ['value'],
    properties: { value: { type: 'number' }, next: { $ref: 'Node' } },
    $id: 'Node',
};

const labelNode = {
    type: 'object',
    required: ['label', 'children'],
    properties: {
        label: { type: 'string' },
        children: { type: 'array', items: { $ref: 'Node' } },
    },
    $id: 'Node',
};

/**
 * TypeBox 1.4.3, whose schemas are the documents.
 */
export const typebox = {
    // `Type.Cyclic({ Node: ... }, 'Node')`
    cyclic: { $defs: { Node: numberNode }, $ref: 'Node' },
    // Another `Type.Cyclic` that also calls its schema `Node`
    otherCyclic: { $defs: { Node: labelNode }, $ref: 'Node' },
    // Both in one `Type.Object`
    twoNodes: {
        type: 'object',
        required: ['a', 'b'],
        properties: {
            a: { $defs: { Node: numberNode }, $ref: 'Node' },
            b: { $defs: { Node: labelNode }, $ref: 'Node' },
        },
    },
    // `Type.Ref('Missing')` with nothing to refer to
    dangling: {
        type: 'object',
        required: ['a'],
        properties: { a: { $ref: 'Missing' } },
    },
} satisfies Record<string, Document>;

/**
 * Written by hand, for references no fixture above uses.
 */
export const handWritten = {
    // References to schemas that are not in `$defs`, one inside another
    pointer: {
        type: 'object',
        properties: {
            a: { type: 'string', minLength: 1 },
            b: { $ref: '#/properties/a' },
            c: { type: 'object', properties: { d: { type: 'integer' } } },
            e: { $ref: '#/properties/c/properties/d' },
            f: { $ref: '#/properties/c' },
            g: {
                type: 'array',
                prefixItems: [{ const: 1 }],
                items: { $ref: '#/properties/g/prefixItems/0' },
            },
        },
    },
    // A nested resource with its own `$id`, referred to by URI, and whose own pointers start from it
    idResource: {
        $schema: draft202012,
        $id: 'https://example.com/schemas/order',
        type: 'object',
        properties: {
            billing: { $ref: 'address' },
            shipping: { $ref: '/schemas/address#' },
            zip: { $ref: 'https://example.com/schemas/address#/$defs/zip' },
            previous: { $ref: 'https://example.com/schemas/order' },
        },
        $defs: {
            address: {
                $schema: draft202012,
                $id: 'address',
                type: 'object',
                properties: { zip: { $ref: '#/$defs/zip' } },
                $defs: { zip: { type: 'string', pattern: String.raw`^\d{5}$` } },
            },
        },
    },
    // Anchors, and boolean schemas as definitions
    anchor: {
        type: 'object',
        properties: {
            a: { $ref: '#item' },
            b: { $ref: '#/$defs/always' },
            c: { $ref: '#/$defs/never' },
            d: { not: { $ref: '#item' } },
        },
        additionalProperties: false,
        $defs: {
            item: { $anchor: 'item', type: 'number' },
            always: true,
            never: false,
            unused: { type: 'string' },
        },
    },
    // A reference to another document
    external: {
        type: 'object',
        properties: { a: { $ref: 'https://example.com/other.json#/$defs/a' } },
    },
    // A reference that depends on where it is evaluated from
    dynamicRef: {
        $dynamicAnchor: 'node',
        type: 'object',
        properties: { next: { $dynamicRef: '#node' } },
    },
} satisfies Record<string, Document>;
