/* eslint-disable @typescript-eslint/no-magic-numbers -- Test data: the samples' values */
/**
 * The schemas every library builds, each the same way its documentation shows:
 *
 * - `user`: an object with a string that starts with `usr_`, an email, a date-time, a length-limited name, an
 *   optional nullable nickname, an optional non-negative integer, and an array of patterned tags. No other keys.
 * - `pair`: a tuple of a string and a number, with nothing after them.
 * - `shape`: a union of a circle and a square, told apart by `kind`.
 * - `tree`: a recursive node with a number and an array of child nodes.
 */
export const schemaIds = ['user', 'pair', 'shape', 'tree'] as const;

/**
 * One of the schemas every library builds.
 */
export type SchemaId = (typeof schemaIds)[number];

/**
 * A value one of the schemas accepts or rejects, by design.
 */
export interface Sample {
    readonly schema: SchemaId;
    /**
     * What it is, as the report names it.
     */
    readonly label: string;
    readonly value: unknown;
    readonly valid: boolean;
}

const user = {
    id: 'usr_1',
    email: 'ann@example.com',
    name: 'Ann',
    createdAt: '2026-12-10T00:00:00Z',
    tags: ['admin'],
};

/**
 * Values each schema accepts or rejects. Each sample breaks at most one rule that a TypeScript type can express, so a
 * type can agree with the schema on all of them: none needs a type to check a length, a pattern or a format. None has
 * a key its schema doesn't declare, which TypeScript only rejects in an object literal.
 */
export const samples: readonly Sample[] = [
    { schema: 'user', label: 'every required key', value: user, valid: true },
    {
        schema: 'user',
        label: 'a null nickname',
        value: { ...user, nickname: null },
        valid: true,
    },
    {
        schema: 'user',
        label: 'every optional key',
        value: { ...user, nickname: 'Annie', age: 30 },
        valid: true,
    },
    {
        schema: 'user',
        label: 'no email',
        value: { id: user.id, name: user.name, createdAt: user.createdAt, tags: user.tags },
        valid: false,
    },
    {
        schema: 'user',
        label: 'an id without the usr_ prefix',
        value: { ...user, id: 'user_1' },
        valid: false,
    },
    {
        schema: 'user',
        label: 'a numeric nickname',
        value: { ...user, nickname: 5 },
        valid: false,
    },
    { schema: 'pair', label: 'a string and a number', value: ['a', 1], valid: true },
    { schema: 'pair', label: 'one item', value: ['a'], valid: false },
    { schema: 'pair', label: 'an extra item', value: ['a', 1, 2], valid: false },
    { schema: 'pair', label: 'the items swapped', value: [1, 'a'], valid: false },
    { schema: 'shape', label: 'a circle', value: { kind: 'circle', radius: 1 }, valid: true },
    { schema: 'shape', label: 'a square', value: { kind: 'square', side: 2 }, valid: true },
    {
        schema: 'shape',
        label: "a circle with a square's side",
        value: { kind: 'circle', side: 2 },
        valid: false,
    },
    {
        schema: 'shape',
        label: 'an unknown kind',
        value: { kind: 'triangle', side: 1 },
        valid: false,
    },
    { schema: 'tree', label: 'a leaf', value: { value: 1, children: [] }, valid: true },
    {
        schema: 'tree',
        label: 'a node with a child',
        value: { value: 1, children: [{ value: 2, children: [] }] },
        valid: true,
    },
    { schema: 'tree', label: 'no children', value: { value: 1 }, valid: false },
    {
        schema: 'tree',
        label: 'a child with a string value',
        value: { value: 1, children: [{ value: 'x', children: [] }] },
        valid: false,
    },
];

/**
 * How the report names a sample.
 *
 * @param sample - a value of one schema
 * @returns its schema and label
 */
export const sampleName = ({ schema, label }: Sample): string => `${schema}: ${label}`;
