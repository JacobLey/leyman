import type { GeneverError, GeneverOptions } from 'genever';
import { assert, expect } from '@leyman/expect';
import { genever, GeneverInvalidSchemaError, GeneverStrictModeError } from 'genever';
import { suite, test } from 'mocha-chain';
import {
    assertionImports,
    equivalentAssertion,
    normalizeModule,
} from '#test/lib/expect-generated.js';
import { jsDoc } from '#test/lib/js-doc.js';
import { typeCheck } from '#test/lib/type-check.js';

const document = (
    paths: Record<string, unknown>,
    components: Record<string, unknown> = {}
): unknown => ({
    paths,
    openapi: '3.1.0',
    info: { title: 'API', version: '1.0.0' },
    components: {
        schemas: { User: { type: 'object', properties: { id: { type: 'string' } } } },
        ...components,
    },
});

/**
 * Assert type expressions over the generated module (e.g. `G.Operations["getUser"]`) are equivalent to
 * the expected types.
 *
 * @param input - OpenAPI document
 * @param expected - TypeScript source of each expected type, keyed by an expression of `G`, the generated module
 * @param options - genever's options
 */
const expectOperations = (
    input: unknown,
    expected: Readonly<Record<string, string>>,
    options: GeneverOptions = {}
): void => {
    const source = genever(input, options);
    const assertion = [
        ...assertionImports,
        "import type * as G from './generated.js';",
        'type User = G.User;',
        ...Object.entries(expected).map(([actual, type]) => equivalentAssertion(actual, type)),
    ].join('\n');
    expect(
        typeCheck({
            'assertion.ts': assertion,
            'generated.ts': source,
            'normalize.ts': normalizeModule,
        }),
        `Generated:\n${source}`
    ).to.deep.equal([]);
};

/**
 * Expect genever to reject a document with an error of a class, at a pointer.
 *
 * @param input - OpenAPI document
 * @param errorClass - the error it throws
 * @param message - what the error says, before its pointer
 * @param pointer - JSON Pointer to the problem
 */
const expectError = (
    input: unknown,
    errorClass: typeof GeneverInvalidSchemaError | typeof GeneverStrictModeError,
    message: string,
    pointer: string
): void => {
    // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
    const error = assert.throws(() => genever(input)) as unknown as GeneverError;
    expect(error).to.be.instanceOf(errorClass);
    expect(error).to.include({ message: `${message} (at ${pointer})`, pointer });
};

const userRef = { $ref: '#/components/schemas/User' };
const jsonUser = { content: { 'application/json': { schema: userRef } } };

suite('OpenAPI operations', () => {
    test('paths by method, and operations by operationId', () => {
        expectOperations(
            document({
                '/users/{id}': {
                    get: { operationId: 'getUser', responses: { 200: jsonUser } },
                },
            }),
            {
                'G.Paths["/users/{id}"]["get"]': 'G.Operations["getUser"]',
                'G.Paths["/users/{id}"]["post"]': 'undefined',
                'G.Operations["getUser"]["responses"][200]["content"]["application/json"]': 'User',
                'G.Operations["getUser"]["requestBody"]': 'undefined',
            }
        );
    });

    test('an inline schema closed by the component it refers to', () => {
        const closed = {
            content: {
                'application/json': {
                    schema: {
                        allOf: [
                            { $ref: '#/components/schemas/Closed' },
                            { type: 'object', properties: { b: { type: 'number' } } },
                        ],
                    },
                },
            },
        };
        expectOperations(
            document(
                { '/closed': { get: { operationId: 'getClosed', responses: { 200: closed } } } },
                {
                    schemas: {
                        User: { type: 'object' },
                        Closed: {
                            type: 'object',
                            properties: { a: { type: 'string' } },
                            additionalProperties: false,
                        },
                    },
                }
            ),
            {
                'G.Operations["getClosed"]["responses"][200]["content"]["application/json"]':
                    '{ a?: string }',
            }
        );
    });

    test('an operation without operationId is inline', () => {
        expectOperations(
            document({
                '/ping': { get: { responses: { 204: { description: 'Pong' } } }, head: {} },
            }),
            {
                'G.Paths["/ping"]["head"]["responses"]': '{}',
                'G.Paths["/ping"]["get"]["responses"][204]':
                    '{ headers: { [key: string]: unknown }; content?: never }',
                'G.Operations': '{}',
            }
        );
    });

    test('parameters by location', () => {
        expectOperations(
            document(
                {
                    '/users/{id}': {
                        parameters: [
                            { name: 'id', in: 'path', schema: { type: 'string' } },
                            { name: 'trace', in: 'header', schema: { type: 'string' } },
                        ],
                        get: {
                            operationId: 'getUser',
                            parameters: [
                                { name: 'fields', in: 'query', schema: { type: 'string' } },
                                {
                                    name: 'page',
                                    in: 'query',
                                    required: true,
                                    schema: { type: 'integer' },
                                },
                                // Replaces the path item's
                                {
                                    name: 'trace',
                                    in: 'header',
                                    required: true,
                                    schema: { type: 'boolean' },
                                },
                                { $ref: '#/components/parameters/Session' },
                                {
                                    name: 'filter',
                                    in: 'query',
                                    content: { 'application/json': { schema: { type: 'number' } } },
                                },
                            ],
                            responses: {},
                        },
                    },
                },
                {
                    parameters: {
                        Session: { name: 'session', in: 'cookie', schema: { type: 'string' } },
                    },
                }
            ),
            {
                'G.Operations["getUser"]["parameters"]': `{
                    query: { fields?: string; page: number; filter?: number };
                    header: { trace: boolean };
                    path: { id: string };
                    cookie?: { session?: string };
                }`,
                'G.Paths["/users/{id}"]["parameters"]': `{
                    query?: never;
                    header?: { trace?: string };
                    path: { id: string };
                    cookie?: never;
                }`,
            }
        );
    });

    test('request bodies and responses, including references', () => {
        expectOperations(
            document(
                {
                    '/users': {
                        post: {
                            operationId: 'createUser',
                            requestBody: { $ref: '#/components/requestBodies/NewUser' },
                            responses: {
                                201: { $ref: '#/components/responses/Created' },
                                default: { description: 'Error', content: { 'text/plain': {} } },
                            },
                        },
                        put: {
                            operationId: 'putUser',
                            requestBody: jsonUser,
                            responses: {},
                        },
                    },
                },
                {
                    requestBodies: { NewUser: { required: true, ...jsonUser } },
                    responses: {
                        Created: {
                            description: 'Created',
                            headers: {
                                Location: { required: true, schema: { type: 'string' } },
                                'X-Rate': { $ref: '#/components/headers/Rate' },
                                Empty: {},
                            },
                            ...jsonUser,
                        },
                    },
                    headers: {
                        Rate: { content: { 'text/plain': { schema: { type: 'integer' } } } },
                    },
                }
            ),
            {
                'G.Operations["createUser"]["requestBody"]':
                    '{ content: { "application/json": User } }',
                'G.Operations["putUser"]["requestBody"]':
                    '{ content: { "application/json": User } } | undefined',
                'G.Operations["createUser"]["responses"]': `{
                    201: {
                        headers: { Location: string; "X-Rate"?: number; Empty?: unknown; [key: string]: unknown };
                        content: { "application/json": User };
                    };
                    default: { headers: { [key: string]: unknown }; content: { "text/plain": unknown } };
                }`,
            }
        );
    });

    test('a request body or header content without a schema is unknown', () => {
        expectOperations(
            document({
                '/raw': {
                    post: {
                        operationId: 'raw',
                        requestBody: { required: true },
                        responses: {
                            200: {
                                description: 'Raw',
                                headers: {
                                    A: { content: {} },
                                    B: { content: { 'text/plain': {} } },
                                },
                            },
                        },
                    },
                },
            }),
            {
                'G.Operations["raw"]["requestBody"]': '{ content?: never }',
                'G.Operations["raw"]["responses"][200]["headers"]':
                    '{ A?: unknown; B?: unknown; [key: string]: unknown }',
            }
        );
    });

    test('a path item reference', () => {
        expectOperations(
            {
                ...(document({ '/a': { $ref: '#/x-paths/a' } }) as object),
                'x-paths': { a: { get: { operationId: 'a', responses: {} } } },
            },
            { 'G.Paths["/a"]["get"]': 'G.Operations["a"]' }
        );
    });

    suite('documentation', () => {
        const source = genever(
            document({
                '/a': {
                    get: {
                        operationId: 'a',
                        summary: 'Get A',
                        responses: { 200: { description: 'The A' }, 204: {} },
                    },
                    put: { description: 'Put it', responses: {} },
                    post: { operationId: 'b', deprecated: true, responses: {} },
                    patch: { operationId: 'c', responses: {} },
                    delete: { responses: {} },
                    head: {
                        operationId: 'd',
                        summary: 'Head',
                        description: 'All of it',
                        deprecated: true,
                        responses: {},
                    },
                },
            })
        );

        test('summary', () => {
            const doc = { description: 'Get A', tags: [] };
            expect(jsDoc(source, 'Operations', 'a')).to.deep.equal(doc);
            expect(jsDoc(source, 'Paths', ['/a', 'get'])).to.deep.equal(doc);
        });

        test('description, of an operation without operationId', () => {
            expect(jsDoc(source, 'Paths', ['/a', 'put'])).to.deep.equal({
                description: 'Put it',
                tags: [],
            });
        });

        test('deprecated', () => {
            expect(jsDoc(source, 'Operations', 'b')).to.deep.equal({
                description: undefined,
                tags: [{ name: 'deprecated', text: undefined }],
            });
        });

        test('summary, description and deprecated', () => {
            expect(jsDoc(source, 'Operations', 'd')).to.deep.equal({
                description: 'Head\n\nAll of it',
                tags: [{ name: 'deprecated', text: undefined }],
            });
        });

        test('of a response', () => {
            expect(jsDoc(source, 'Operations', ['a', 'responses', '200'])).to.deep.equal({
                description: 'The A',
                tags: [],
            });
        });

        test('none, without any', () => {
            expect(jsDoc(source, 'Operations', 'c')).to.equal(undefined);
            expect(jsDoc(source, 'Paths', ['/a', 'delete'])).to.equal(undefined);
            expect(jsDoc(source, 'Operations', ['a', 'responses', '204'])).to.equal(undefined);
        });
    });

    suite('schemas with their own $id', () => {
        /**
         * A schema with its own `$id`, whose `$ref` resolves against it.
         *
         * @param value - the only value of the schema
         * @returns schema
         */
        const resource = (value: string): Record<string, unknown> => ({
            $id: `https://example.test/${value}`,
            $ref: '#/$defs/Value',
            $defs: { Value: { const: value } },
        });
        const json = (value: string): Record<string, unknown> => ({
            content: { 'application/json': { schema: resource(value) } },
        });

        test('in an operation', () => {
            expectOperations(
                document({
                    '/a': {
                        parameters: [{ name: 'p', in: 'query', schema: resource('pathParam') }],
                        post: {
                            operationId: 'op',
                            parameters: [{ name: 'q', in: 'query', schema: resource('opParam') }],
                            requestBody: json('body'),
                            responses: {
                                200: {
                                    headers: { h: { schema: resource('header') } },
                                    ...json('response'),
                                },
                            },
                        },
                    },
                }),
                {
                    'G.Operations["op"]["parameters"]["query"]':
                        '{ p?: "pathParam"; q?: "opParam" } | undefined',
                    'G.Operations["op"]["requestBody"]':
                        '{ content: { "application/json": "body" } } | undefined',
                    'G.Operations["op"]["responses"][200]':
                        '{ headers: { h?: "header"; [key: string]: unknown }; content: { "application/json": "response" } }',
                }
            );
        });

        test('in components', () => {
            expectOperations(
                document(
                    {
                        '/a': {
                            get: {
                                operationId: 'op',
                                parameters: [{ $ref: '#/components/parameters/P' }],
                                responses: { 200: { $ref: '#/components/responses/R' } },
                            },
                        },
                    },
                    {
                        parameters: { P: { name: 'p', in: 'query', schema: resource('param') } },
                        headers: { H: { schema: resource('header') } },
                        responses: {
                            R: {
                                headers: { h: { $ref: '#/components/headers/H' } },
                                ...json('response'),
                            },
                        },
                    }
                ),
                {
                    'G.Operations["op"]["parameters"]["query"]': '{ p?: "param" } | undefined',
                    'G.Operations["op"]["responses"][200]':
                        '{ headers: { h?: "header"; [key: string]: unknown }; content: { "application/json": "response" } }',
                }
            );
        });
    });

    suite('generic types keyed by operationId', () => {
        const helpers = document({
            '/users/{id}': {
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                ],
                get: {
                    operationId: 'getUser',
                    parameters: [{ name: 'fields', in: 'query', schema: { type: 'string' } }],
                    responses: { 200: jsonUser, 404: { description: 'Missing' } },
                },
                put: {
                    operationId: 'putUser',
                    requestBody: { required: true, ...jsonUser },
                    responses: { default: { description: 'Error', content: { 'text/plain': {} } } },
                },
                patch: { operationId: 'patchUser', requestBody: jsonUser, responses: {} },
            },
            '/health': { get: { operationId: 'health', responses: {} } },
        });

        test('what a call sends: parameters by location, and the JSON body, each if it has them', () => {
            expectOperations(helpers, {
                'G.OperationInput<"getUser">':
                    '{ readonly path: { id: string } } & { readonly query?: { fields?: string } }',
                'G.OperationInput<"putUser">':
                    '{ readonly body: User } & { readonly path: { id: string } }',
                'G.OperationInput<"patchUser">':
                    '{ readonly body?: User } & { readonly path: { id: string } }',
                'G.OperationInput<"health">': 'unknown',
            });
        });

        test('every response, as status and JSON body', () => {
            expectOperations(helpers, {
                'G.OperationResult<"getUser">':
                    '{ readonly status: 200; readonly body: User } | { readonly status: 404; readonly body: undefined }',
                'G.OperationResult<"putUser">':
                    '{ readonly status: number; readonly body: undefined }',
            });
        });

        test('JSON of any media type', () => {
            const text = (value: string): Record<string, unknown> => ({
                schema: { const: value },
            });
            expectOperations(
                document({
                    '/a': {
                        post: {
                            operationId: 'op',
                            requestBody: {
                                required: true,
                                content: {
                                    'application/vnd.api+json': text('api'),
                                    'application/xml': text('xml'),
                                },
                            },
                            responses: {
                                200: { content: { 'application/json; charset=utf-8': text('a') } },
                                201: {
                                    content: {
                                        'application/json': text('b'),
                                        'application/hal+json;v=1': text('c'),
                                    },
                                },
                                400: { content: { 'application/problem+json': text('d') } },
                                // May be JSON, or not
                                500: { content: { '*/*': text('e'), 'application/*': text('f') } },
                                // Many JSON values, not one
                                502: { content: { 'application/jsonl': text('g') } },
                            },
                        },
                    },
                }),
                {
                    'G.OperationInput<"op">': '{ readonly body: "api" }',
                    'G.OperationResult<"op">': `{ readonly status: 200; readonly body: "a" } |
                        { readonly status: 201; readonly body: "b" | "c" } |
                        { readonly status: 400; readonly body: "d" } |
                        { readonly status: 500; readonly body: undefined } |
                        { readonly status: 502; readonly body: undefined }`,
                }
            );
        });

        test('a misspelled operationId is a type error', () => {
            const source = genever(helpers);

            expect(
                typeCheck({
                    'generated.ts': source,
                    'use.ts':
                        "import type { OperationInput } from './generated.js';\nexport type Input = OperationInput<'getUsers'>;",
                })
            ).to.have.length(1);
        });

        suite('with parameterDefaults', () => {
            const defaults = document(
                {
                    '/users/{id}': {
                        get: {
                            operationId: 'listUsers',
                            parameters: [
                                {
                                    name: 'id',
                                    in: 'path',
                                    required: true,
                                    schema: { type: 'string' },
                                },
                                {
                                    name: 'limit',
                                    in: 'query',
                                    schema: { type: 'integer', default: 20 },
                                },
                                { name: 'q', in: 'query', schema: { type: 'string' } },
                                {
                                    name: 'X-Page',
                                    in: 'header',
                                    schema: { $ref: '#/components/schemas/Page' },
                                },
                            ],
                            responses: {},
                        },
                    },
                },
                {
                    schemas: {
                        User: { type: 'object', properties: { id: { type: 'string' } } },
                        Page: { type: 'integer', default: 1 },
                    },
                }
            );

            test('a parameter with a default is always there for the handler', () => {
                expectOperations(
                    defaults,
                    {
                        'G.OperationRequest<"listUsers">': `{ readonly path: { id: string } } &
                            { readonly query: { limit: number; q?: string } } &
                            { readonly header: { "X-Page": number } }`,
                        'G.OperationInput<"listUsers">': `{ readonly path: { id: string } } &
                            { readonly query?: { limit?: number; q?: string } } &
                            { readonly header?: { "X-Page"?: number } }`,
                    },
                    { parameterDefaults: true }
                );
            });

            test('a parameter without a schema, or with a boolean one, has no default', () => {
                expectOperations(
                    document({
                        '/a': {
                            get: {
                                operationId: 'op',
                                parameters: [
                                    {
                                        name: 'q',
                                        in: 'query',
                                        content: {
                                            'application/json': { schema: { type: 'number' } },
                                        },
                                    },
                                    { name: 'b', in: 'query', schema: true },
                                ],
                                responses: {},
                            },
                        },
                    }),
                    {
                        'G.OperationRequest<"op">':
                            '{ readonly query?: { q?: number; b?: unknown } }',
                    },
                    { parameterDefaults: true }
                );
            });

            test('is off by default', () => {
                expect(genever(defaults)).not.to.contain('OperationRequest');
            });
        });

        test('are documented, and only those a caller uses are exported', () => {
            const source = genever(helpers, { parameterDefaults: true });
            const helper = (name: string): unknown => ({
                doc: jsDoc(source, name),
                exported:
                    typeCheck({
                        'generated.ts': source,
                        'use.ts': `export type { ${name} } from './generated.js';`,
                    }).length === 0,
            });

            expect({
                OperationField: helper('OperationField'),
                OperationJson: helper('OperationJson'),
                OperationInput: helper('OperationInput'),
                OperationResult: helper('OperationResult'),
                OperationRequest: helper('OperationRequest'),
                OperationRequestParameters: helper('OperationRequestParameters'),
            }).to.deep.equal({
                OperationField: {
                    doc: {
                        description:
                            '`{ [Key]: Value }`, optional when `Value` may be `undefined`, and left out when there is no `Value`.',
                        tags: [],
                    },
                    exported: false,
                },
                OperationJson: {
                    doc: {
                        description:
                            'The JSON content of a request body or response, of `application/json` or a `+json` media type: `undefined` when it has none, or may be left out.',
                        tags: [],
                    },
                    exported: false,
                },
                OperationInput: {
                    doc: {
                        description:
                            'What a call to an operation sends: its parameters by location, and its JSON `body`, each only if it has them.',
                        tags: [],
                    },
                    exported: true,
                },
                OperationResult: {
                    doc: {
                        description:
                            'Every response an operation documents, as `{ status, body }`, so checking `status` narrows `body`. A status that is not a number (`default`, `2XX`) is `number`.',
                        tags: [],
                    },
                    exported: true,
                },
                OperationRequest: {
                    doc: {
                        description:
                            "What a server's handler gets for an operation, once a validator that fills in defaults (such as Ajv's `useDefaults`) has run: as `OperationInput`, but a parameter whose schema has a `default` is always there.",
                        tags: [],
                    },
                    exported: true,
                },
                OperationRequestParameters: {
                    doc: {
                        description:
                            "Each operation's `parameters`, as a validator that fills in defaults leaves them.",
                        tags: [],
                    },
                    exported: false,
                },
            });
        });

        test('a component named Exclude does not shadow the global they use', () => {
            expectOperations(
                document(
                    {
                        '/users': {
                            get: {
                                operationId: 'listUsers',
                                parameters: [
                                    { name: 'q', in: 'query', schema: { type: 'string' } },
                                ],
                                responses: {},
                            },
                        },
                    },
                    { schemas: { User: { type: 'string' }, Exclude: { type: 'number' } } }
                ),
                {
                    'G.OperationInput<"listUsers">': '{ readonly query?: { q?: string } }',
                    'G.Exclude2': 'number',
                }
            );
        });

        test('a component named OperationInput keeps its name', () => {
            const source = genever(
                document(
                    { '/health': { get: { operationId: 'health', responses: {} } } },
                    { schemas: { OperationInput: { type: 'string' } } }
                )
            );

            expect(typeCheck({ 'generated.ts': source })).to.deep.equal([]);
            expect(source)
                .to.contain('export type OperationInput = string')
                .and.to.contain('OperationInput2');
        });
    });

    test('no paths, no operation types', () => {
        expect(genever(document({}))).to.contain('export type Paths');
        expect(
            genever({ openapi: '3.1.0', info: { title: 'API', version: '1.0.0' } })
        ).not.to.contain('Paths');
    });

    test('a component named Paths keeps its name', () => {
        const source = genever({
            openapi: '3.1.0',
            info: { title: 'API', version: '1.0.0' },
            paths: {},
            components: { schemas: { Paths: { type: 'string' } } },
        });

        expect(typeCheck({ 'generated.ts': source })).to.deep.equal([]);
        expect(source).to.contain('export type Paths = string').and.to.contain('Paths2');
    });

    suite('invalid', () => {
        test('operationId used twice', () => {
            expect(() =>
                genever(
                    document({
                        '/a': { get: { operationId: 'x', responses: {} } },
                        '/b': { get: { operationId: 'x', responses: {} } },
                    })
                )
            ).to.throw(GeneverInvalidSchemaError, 'operationId "x"');
        });

        test('parameters is not an array', () => {
            expect(() =>
                genever(document({ '/a': { get: { parameters: {}, responses: {} } } }))
            ).to.throw(GeneverInvalidSchemaError, 'parameters must be an array');
        });

        test('a parameter without a location', () => {
            expect(() =>
                genever(
                    document({
                        '/a': { get: { parameters: [{ name: 'a', in: 'body' }], responses: {} } },
                    })
                )
            ).to.throw(GeneverInvalidSchemaError, 'A parameter needs a name');
        });

        test('a parameter whose name is not a string', () => {
            expectError(
                document({
                    '/a': { get: { parameters: [{ name: 5, in: 'query' }], responses: {} } },
                }),
                GeneverInvalidSchemaError,
                'A parameter needs a name, and "in" one of query, header, path, cookie',
                '#/paths/~1a/get/parameters/0'
            );
        });

        test('a reference object whose $ref is not a string', () => {
            expectError(
                document({ '/a': { get: { parameters: [{ $ref: 5 }], responses: {} } } }),
                GeneverInvalidSchemaError,
                '$ref must be a string',
                '#/paths/~1a/get/parameters/0/$ref'
            );
        });

        test("a parameter's schema refers to nothing", () => {
            expectError(
                document({
                    '/a': {
                        get: {
                            parameters: [
                                {
                                    name: 'q',
                                    in: 'query',
                                    schema: { $ref: '#/components/schemas/Missing' },
                                },
                            ],
                            responses: {},
                        },
                    },
                }),
                GeneverInvalidSchemaError,
                '$ref "#/components/schemas/Missing" does not resolve to a schema in the document',
                '#/paths/~1a/get/parameters/0/schema/$ref'
            );
        });

        test("a parameter's schema is null", () => {
            expectError(
                document({
                    '/a': {
                        get: {
                            parameters: [{ name: 'q', in: 'query', schema: null }],
                            responses: {},
                        },
                    },
                }),
                GeneverInvalidSchemaError,
                'Must be an object',
                '#/paths/~1a/get/parameters/0/schema'
            );
        });

        test("a parameter's schema only refers to itself", () => {
            expectError(
                document(
                    {
                        '/a': {
                            get: {
                                parameters: [
                                    {
                                        name: 'q',
                                        in: 'query',
                                        schema: { $ref: '#/components/schemas/Loop' },
                                    },
                                ],
                                responses: {},
                            },
                        },
                    },
                    { schemas: { Loop: { $ref: '#/components/schemas/Loop' } } }
                ),
                GeneverStrictModeError,
                '$ref "#/components/schemas/Loop" refers back to a schema it is part of, without a property or item in between, so it never matches',
                '#/components/schemas/Loop/$ref'
            );
        });

        test('a media type that is not an object', () => {
            expectError(
                document({
                    '/a': {
                        get: { responses: { 200: { content: { 'application/json': null } } } },
                    },
                }),
                GeneverInvalidSchemaError,
                'Must be an object',
                '#/paths/~1a/get/responses/200/content/application~1json'
            );
        });

        test('paths is not an object', () => {
            expect(() => genever({ ...(document({}) as object), paths: [] })).to.throw(
                GeneverInvalidSchemaError
            );
        });
    });
});
