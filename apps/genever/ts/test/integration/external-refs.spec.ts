/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import type { TmpDirContext } from './lib/fixtures.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@leyman/expect';
import { geneverFile, GeneverLoadError } from 'genever';
import { beforeEach, suite } from 'mocha-chain';
import { expectTypes } from '#test/lib/expect-generated.js';
import { fakeFetch } from './lib/fake-fetch.js';
import { createTmpDir } from './lib/fixtures.js';
import { startSchemaServer } from './lib/server.js';

const data = (file: string): string =>
    Path.join(import.meta.dirname, '../../test/data/external', file);

suite('external references', () => {
    const withTmpDir = beforeEach(createTmpDir);
    withTmpDir.afterEach(async ctx => {
        await ctx.tmpDir.cleanup();
    });

    /**
     * Generate types for a file into the temporary directory, and read them back.
     *
     * @param input - path of the schema to genever
     * @param output - path to write the types to
     * @param options - passed to geneverFile
     * @param options.name - name of the root schema's type
     * @returns generated TypeScript source
     */
    const generateTo = async (
        input: string,
        output: string,
        options: { name?: string } = {}
    ): Promise<string> => {
        await geneverFile(input, { check: false, output, ...options });
        return readFile(output, 'utf8');
    };

    withTmpDir.test('bundles referenced files into one', async ctx => {
        const source = await generateTo(data('root.json'), ctx.resolve('root.ts'));

        // Both files are titled Address: the first loaded, by `billing`, which sorts before `home`, keeps the name
        expectTypes(source, {
            Schema: '{ home: Address2; work?: Address2; billing?: Address; name?: Name; email?: Email; tree?: Tree; money?: Money }',
            Address: '{ line1: string }',
            Address2: '{ city: string; country?: Country }',
            Country: '"US" | "FR"',
            Name: 'string',
            Email: 'string',
            Tree: '{ value: number; children: Tree[] }',
            Money: '{ currency?: Currency2 }',
            Currency2: '"USD" | "EUR"',
        });
    });

    withTmpDir.test('a file that only groups definitions is not a type', async ctx => {
        const source = await generateTo(data('root.json'), ctx.resolve('root.ts'));

        expect(source).not.to.contain('SharedDefinitions');
    });

    withTmpDir.test('an input without definitions', async ctx => {
        const source = await generateTo(data('no-defs.json'), ctx.resolve('no-defs.ts'));

        expectTypes(source, {
            Schema: '{ tree?: Tree }',
            Tree: '{ value: number; children: Tree[] }',
        });
    });

    withTmpDir.test('an input that is false, without references', async ctx => {
        await writeFile(ctx.resolve('input.json'), 'false');

        expectTypes(await generateTo(ctx.resolve('input.json'), ctx.resolve('input.ts')), {
            Schema: 'never',
        });
    });

    withTmpDir.test('a loaded schema is named after its title', async ctx => {
        await ctx.writeJson('input.json', {
            type: 'object',
            properties: { a: { $ref: './a.json' } },
        });
        await ctx.writeJson('a.json', { title: 'Pet', type: 'string' });

        expectTypes(await generateTo(ctx.resolve('input.json'), ctx.resolve('input.ts')), {
            Schema: '{ a?: Pet }',
            Pet: 'string',
        });
    });

    withTmpDir.test("a relative root $id resolves once, against the input's path", async ctx => {
        await ctx.writeJson('input.json', { $id: 'sub/input.json', $ref: 'b.json' });
        await mkdir(ctx.resolve('sub'));
        await ctx.writeJson('sub/b.json', { type: 'string' });

        expectTypes(await generateTo(ctx.resolve('input.json'), ctx.resolve('input.ts')), {
            Schema: 'B',
            B: 'string',
        });
    });

    withTmpDir.test(
        "a loaded file's relative root $id resolves once, against its path",
        async ctx => {
            await ctx.writeJson('input.json', { $ref: 'a.json' });
            await ctx.writeJson('a.json', { $id: 'sub/a.json', $ref: 'b.json' });
            await mkdir(ctx.resolve('sub'));
            await ctx.writeJson('sub/b.json', { type: 'string' });

            expectTypes(await generateTo(ctx.resolve('input.json'), ctx.resolve('input.ts')), {
                Schema: 'A',
                A: 'B',
                B: 'string',
            });
        }
    );

    withTmpDir.test('a file that refers back to the input', async ctx => {
        const source = await generateTo(data('cycle.json'), ctx.resolve('cycle.ts'));

        expectTypes(source, {
            Schema: '{ child?: CycleChild }',
            CycleChild: '{ parent?: Schema }',
        });
    });

    withTmpDir.test('URLs, and their relative references', async ctx => {
        const server = await startSchemaServer();
        try {
            await writeFile(
                ctx.resolve('input.json'),
                JSON.stringify({
                    type: 'object',
                    properties: {
                        remote: { $ref: `${server.url}/remote.json` },
                        root: { $ref: `${server.url}/` },
                    },
                })
            );
            const source = await generateTo(ctx.resolve('input.json'), ctx.resolve('input.ts'), {
                name: 'Input',
            });

            expectTypes(source, {
                Input: '{ remote?: Remote; root?: Schema }',
                Remote: '{ id?: Remote2 }',
                Remote2: '`rem_${string}`',
                Schema: 'boolean',
            });
        } finally {
            await server.close();
        }
    });

    withTmpDir.test('OpenAPI document', async ctx => {
        const source = await generateTo(data('openapi.json'), ctx.resolve('openapi.ts'));

        expectTypes(source, {
            User: 'Address',
            Address: '{ city: string; country?: Country }',
            Country: '"US" | "FR"',
            Tree: '{ value: number; children: Tree[] }',
        });
    });

    withTmpDir.test('an OpenAPI document without components', async ctx => {
        await ctx.writeJson('tree.json', {
            type: 'object',
            properties: { value: { type: 'number' } },
        });
        await ctx.writeJson('api.json', {
            openapi: '3.1.0',
            info: { title: 'API', version: '1.0.0' },
            paths: {
                '/tree': {
                    get: {
                        responses: {
                            200: {
                                description: 'A tree',
                                content: {
                                    'application/json': { schema: { $ref: './tree.json' } },
                                },
                            },
                        },
                    },
                },
            },
        });
        const source = await generateTo(ctx.resolve('api.json'), ctx.resolve('api.ts'));

        expectTypes(source, { Tree: '{ value?: number }' });
    });

    withTmpDir.test('files referenced by the schemas of operations', async ctx => {
        const json = (name: string): Record<string, unknown> => ({
            content: { 'application/json': { schema: { $ref: `./${name}.json` } } },
        });
        await ctx.writeJson('openapi.json', {
            openapi: '3.1.0',
            info: { title: 'API', version: '1.0.0' },
            paths: {
                '/a/{id}': {
                    parameters: [{ name: 'id', in: 'path', schema: { $ref: './id.json' } }],
                    post: {
                        operationId: 'createA',
                        parameters: [{ name: 'q', in: 'query', ...json('query') }],
                        requestBody: { $ref: '#/components/requestBodies/Body' },
                        responses: {
                            200: {
                                description: 'ok',
                                headers: { 'x-a': { schema: { $ref: './header.json' } } },
                                ...json('response'),
                            },
                        },
                    },
                },
                '/b': { $ref: '#/components/pathItems/B' },
            },
            components: {
                requestBodies: { Body: json('body') },
                pathItems: {
                    B: { get: { operationId: 'getB', responses: { 204: json('item') } } },
                },
            },
        });
        for (const name of ['id', 'query', 'header', 'response', 'body', 'item']) {
            await ctx.writeJson(`${name}.json`, { type: 'string', const: name });
        }

        const source = await generateTo(ctx.resolve('openapi.json'), ctx.resolve('openapi.ts'));

        expectTypes(source, {
            Id: '"id"',
            Query: '"query"',
            Header: '"header"',
            Response: '"response"',
            Body: '"body"',
            Item: '"item"',
        });
    });

    withTmpDir.test(
        'files referenced by an OpenAPI 3.0 document are OpenAPI 3.0 schemas',
        async ctx => {
            const source = await generateTo(data('openapi-30.json'), ctx.resolve('openapi-30.ts'));

            expectTypes(source, {
                User: 'Nullable',
                Nullable: '{ nickname?: string | null; age?: number }',
            });
        }
    );

    withTmpDir.test('in parallel', async ctx => {
        const [first, second] = await Promise.all([
            generateTo(data('no-defs.json'), ctx.resolve('first.ts')),
            generateTo(data('cycle.json'), ctx.resolve('second.ts')),
        ]);

        expect(first).to.contain('Tree');
        expect(second).to.contain('CycleChild');
    });

    withTmpDir.test(
        'a file whose $id is not its path, a draft 7 anchor, and a boolean schema',
        async ctx => {
            // `elsewhere` is never loaded (fetch is off), but another file declares it
            await geneverFile(data('assorted.json'), {
                check: false,
                output: ctx.resolve('assorted.ts'),
                fetch: false,
            });

            expectTypes(await ctx.read('assorted.ts'), {
                Schema: '{ declared?: Declared; thing?: AnchorId; nothing?: Nothing; elsewhere?: Elsewhere; declaring?: Elsewhere; everything?: Everything }',
                Declared: 'string',
                AnchorId: 'number',
                Nothing: 'never',
                Elsewhere: 'boolean',
                Everything: 'unknown',
            });
        }
    );

    suite('draft-04', () => {
        // eslint-disable-next-line unicorn/prefer-https -- draft-04's own $schema is http
        const draft04 = 'http://json-schema.org/draft-04/schema#';

        withTmpDir.test('a loaded file names resources with id', async ctx => {
            await ctx.writeJson('input.json', {
                type: 'object',
                properties: { legacy: { $ref: './legacy.json' } },
            });
            await ctx.writeJson('legacy.json', {
                $schema: draft04,
                id: 'https://example.test/legacy.json',
                type: 'object',
                properties: { item: { $ref: 'item.json' } },
                definitions: { Item: { id: 'item.json', type: 'string' } },
            });
            await geneverFile(ctx.resolve('input.json'), {
                check: false,
                output: ctx.resolve('input.ts'),
                fetch: false,
            });

            expectTypes(await ctx.read('input.ts'), {
                Schema: '{ legacy?: Legacy }',
                Legacy: '{ item?: Item }',
                Item: 'string',
            });
        });

        withTmpDir.test("a file without a $schema is in the input's dialect", async ctx => {
            await ctx.writeJson('input.json', {
                $schema: draft04,
                type: 'object',
                properties: { plain: { $ref: './plain.json' } },
            });
            await ctx.writeJson('plain.json', {
                type: 'object',
                properties: { b: { $ref: 'https://example.test/b' } },
                definitions: { B: { id: 'https://example.test/b', type: 'number' } },
            });
            await geneverFile(ctx.resolve('input.json'), {
                check: false,
                output: ctx.resolve('input.ts'),
                fetch: false,
            });

            expectTypes(await ctx.read('input.ts'), {
                Schema: '{ plain?: Plain }',
                Plain: '{ b?: B }',
                B: 'number',
            });
        });

        withTmpDir.test(
            'a file without a $schema in a 2020-12 input is not draft-04',
            async ctx => {
                await ctx.writeJson('input.json', {
                    type: 'object',
                    properties: { plain: { $ref: './plain.json' } },
                });
                await ctx.writeJson('plain.json', {
                    type: 'object',
                    properties: { b: { $ref: 'https://example.test/b' } },
                    definitions: { B: { id: 'https://example.test/b', type: 'number' } },
                });

                const thrown: unknown = await expect(
                    geneverFile(ctx.resolve('input.json'), {
                        check: false,
                        output: ctx.resolve('input.ts'),
                        fetch: false,
                    })
                ).to.be.rejectedWith(GeneverLoadError);
                const plain = pathToFileURL(ctx.resolve('plain.json')).href;
                expect(thrown).to.include({
                    message: `Could not load "https://example.test/b", referenced from "${plain}": loading URLs is disabled (at #/properties/b/$ref)`,
                    pointer: '#/properties/b/$ref',
                    referencedFrom: plain,
                });
            }
        );
    });

    suite('allowed hosts', () => {
        // Keyed as `fetch` is called with it, e.g. lowercase
        const schemaAt = (url: string): Record<string, string> => {
            const { href } = new URL(url);
            return { [href]: '{ "type": "string" }' };
        };

        /**
         * Generate types for a schema that references a URL.
         *
         * @param ctx - test context
         * @param url - URL of a schema, whose file name is `a.json`
         * @param fetch - allowed hosts
         * @returns generated TypeScript source
         */
        const generateFor = async (
            ctx: TmpDirContext,
            url: string,
            fetch: readonly string[]
        ): Promise<string> => {
            await ctx.writeJson('input.json', {
                type: 'object',
                properties: { a: { $ref: url } },
            });
            await geneverFile(ctx.resolve('input.json'), {
                check: false,
                output: ctx.resolve('input.ts'),
                fetch,
            });
            return ctx.read('input.ts');
        };

        // Allowed hosts, and a URL they allow
        const allowed: Record<string, [readonly string[], string]> = {
            'a host': [['example.test'], 'https://example.test/a.json'],
            'a host on any port': [['example.test'], 'https://example.test:8443/a.json'],
            'a host and port': [['example.test:8443'], 'https://example.test:8443/a.json'],
            'the default port': [['example.test:443'], 'https://example.test/a.json'],
            'the default port of HTTP': [['example.test:80'], 'http://example.test/a.json'],
            'any case': [['EXAMPLE.test'], 'https://example.TEST/a.json'],
            'an IPv6 address': [['[::1]:8080'], 'http://[0::1]:8080/a.json'],
            'a subdomain': [['*.example.test'], 'https://api.example.test/a.json'],
            'a nested subdomain': [['*.example.test'], 'https://v1.api.example.test/a.json'],
            'one of many hosts': [['other.test', 'example.test'], 'https://example.test/a.json'],
        };
        for (const [name, [hosts, url]] of Object.entries(allowed)) {
            withTmpDir.test(`allows ${name}`, async ctx => {
                const fake = fakeFetch({ schemas: schemaAt(url) });
                try {
                    expectTypes(await generateFor(ctx, url, hosts), {
                        Schema: '{ a?: A }',
                        A: 'string',
                    });
                } finally {
                    fake.restore();
                }
            });
        }

        // Allowed hosts, and a URL they don't allow
        const disallowed: Record<string, [readonly string[], string]> = {
            'a subdomain of a host': [['example.test'], 'https://api.example.test/a.json'],
            'another port': [['example.test:8443'], 'https://example.test/a.json'],
            'the domain of its subdomains': [['*.example.test'], 'https://example.test/a.json'],
            'a host that ends the same': [['*.example.test'], 'https://badexample.test/a.json'],
            'no hosts': [[], 'https://example.test/a.json'],
        };
        for (const [name, [hosts, url]] of Object.entries(disallowed)) {
            withTmpDir.test(`does not allow ${name}`, async ctx => {
                const fake = fakeFetch({ schemas: schemaAt(url) });
                try {
                    await expect(generateFor(ctx, url, hosts)).to.be.rejectedWith(
                        GeneverLoadError,
                        /not an allowed host/v
                    );
                    expect(fake.requested).to.deep.equal([]);
                } finally {
                    fake.restore();
                }
            });
        }

        withTmpDir.test('follows redirects to allowed hosts', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/a.json': 'https://cdn.example.test/v2/a.json' },
                schemas: schemaAt('https://cdn.example.test/v2/a.json'),
            });
            try {
                expectTypes(
                    await generateFor(ctx, 'https://example.test/a.json', [
                        'example.test',
                        '*.example.test',
                    ]),
                    { Schema: '{ a?: A }', A: 'string' }
                );
                expect(fake.cancelled).to.deep.equal(['https://example.test/a.json']);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('resolves references against where a URL redirects to', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/v1/a.json': 'https://example.test/v2/a.json' },
                schemas: {
                    'https://example.test/v2/a.json': '{ "$ref": "./b.json" }',
                    'https://example.test/v2/b.json': '{ "type": "string" }',
                },
            });
            try {
                expectTypes(
                    await generateFor(ctx, 'https://example.test/v1/a.json', ['example.test']),
                    { Schema: '{ a?: A }', A: 'B', B: 'string' }
                );
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('a URL that redirects to a schema already loaded', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/moved.json': 'https://example.test/b.json' },
                schemas: {
                    'https://example.test/a.json': '{ "$ref": "b.json" }',
                    'https://example.test/b.json': '{ "type": "string" }',
                },
            });
            try {
                await ctx.writeJson('input.json', {
                    type: 'object',
                    properties: {
                        a: { $ref: 'https://example.test/a.json' },
                        moved: { $ref: 'https://example.test/moved.json' },
                    },
                });
                await geneverFile(ctx.resolve('input.json'), {
                    check: false,
                    output: ctx.resolve('input.ts'),
                    fetch: ['example.test'],
                });
                // A type for a.json, though it only refers to b.json, but not for moved.json, which only redirects to it
                const source = await ctx.read('input.ts');
                expectTypes(source, {
                    Schema: '{ a?: A; moved?: B }',
                    A: 'B',
                    B: 'string',
                });
                expect(source).not.to.contain('Moved');
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('asks for a JSON Schema, JSON, or else YAML', async ctx => {
            const fake = fakeFetch({ schemas: schemaAt('https://example.test/a.json') });
            try {
                await generateFor(ctx, 'https://example.test/a.json', ['example.test']);
                expect(fake.headers.map(headers => headers.get('accept'))).to.deep.equal([
                    'application/schema+json, application/json, application/yaml;q=0.9',
                ]);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('follows as many redirects as fetch does', async ctx => {
            // `r0.json` redirects to `r1.json`, and so on, 20 times
            const redirects = Object.fromEntries(
                Array.from({ length: 20 }, (_, i) => [
                    `https://example.test/r${i}.json`,
                    `https://example.test/r${i + 1}.json`,
                ])
            );
            const fake = fakeFetch({
                redirects,
                schemas: schemaAt('https://example.test/r20.json'),
            });
            try {
                expectTypes(
                    await generateFor(ctx, 'https://example.test/r0.json', ['example.test']),
                    { Schema: '{ a?: string }' }
                );
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('follows a redirect from https to http', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/a.json': 'http://example.test/a.json' },
                schemas: schemaAt('http://example.test/a.json'),
            });
            try {
                expectTypes(
                    await generateFor(ctx, 'https://example.test/a.json', ['example.test']),
                    { Schema: '{ a?: A }', A: 'string' }
                );
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('a redirect without a location is an HTTP error', async ctx => {
            const url = 'https://example.test/a.json';
            const fake = fakeFetch({
                responses: {
                    [url]: () => new Response('', { status: 302 }),
                },
                schemas: {},
            });
            try {
                const thrown: unknown = await expect(
                    generateFor(ctx, url, ['example.test'])
                ).to.be.rejectedWith(GeneverLoadError);
                expect(thrown).to.include({
                    message: `Could not load "${url}": HTTP 302 (at #/properties/a/$ref)`,
                    pointer: '#/properties/a/$ref',
                });
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('a location without a redirect status is not followed', async ctx => {
            const url = 'https://example.test/a.json';
            const fake = fakeFetch({
                responses: {
                    [url]: () =>
                        new Response('{ "type": "string" }', {
                            headers: { location: 'https://example.test/b.json' },
                        }),
                },
                schemas: { 'https://example.test/b.json': '{ "type": "number" }' },
            });
            try {
                expectTypes(await generateFor(ctx, url, ['example.test']), {
                    Schema: '{ a?: A }',
                    A: 'string',
                });
                expect(fake.requested).to.deep.equal([url]);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('loads each URL once, whatever its fragment', async ctx => {
            const fake = fakeFetch({ schemas: {} });
            try {
                await ctx.writeJson('input.json', {
                    type: 'object',
                    properties: {
                        a: { $ref: 'https://example.test/missing.json' },
                        b: { $ref: 'https://example.test/missing.json#/$defs/B' },
                    },
                });
                await expect(
                    geneverFile(ctx.resolve('input.json'), {
                        check: false,
                        output: ctx.resolve('input.ts'),
                        fetch: ['example.test'],
                    })
                ).to.be.rejectedWith(GeneverLoadError);
                expect(fake.requested).to.deep.equal(['https://example.test/missing.json']);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('does not follow redirects to other hosts', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/a.json': 'https://elsewhere.test/a.json' },
                schemas: schemaAt('https://elsewhere.test/a.json'),
            });
            try {
                await expect(
                    generateFor(ctx, 'https://example.test/a.json', ['example.test'])
                ).to.be.rejectedWith(GeneverLoadError, /elsewhere\.test is not an allowed host/v);
                expect(fake.requested).to.deep.equal(['https://example.test/a.json']);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('reads no files a URL refers to', async ctx => {
            await ctx.writeJson('secret.json', { enum: ['secret'] });
            const directory = pathToFileURL(ctx.resolve('.')).href;
            const secret = `${directory}/secret.json`;
            const url = 'https://example.test/a.json';
            const refused = `Could not load "${secret}", referenced from "${url}": a URL can't refer to files`;
            const identified = `Could not load "${url}": it identifies as "${secret}", which only a file can (`;
            for (const [schema, others, message] of [
                [{ $ref: secret }, {}, refused],
                // Whether or not the input reads it too
                [{ $ref: secret }, { a: { $ref: 'secret.json' } }, refused],
                [
                    { $ref: `${directory}/input.json#/$defs/a` },
                    {},
                    `Could not load "${directory}/input.json", referenced from "${url}": a URL can't refer to files`,
                ],
                // A schema in an OpenAPI document
                [
                    { openapi: '3.1.0', components: { schemas: { A: { $ref: secret } } } },
                    {},
                    refused,
                ],
                // It can't stand in for a file either
                [{ $id: secret, type: 'string' }, {}, identified],
                [{ $defs: { a: { $id: secret } } }, { a: { $ref: 'secret.json' } }, identified],
                [
                    { openapi: '3.1.0', components: { schemas: { A: { $id: secret } } } },
                    {},
                    identified,
                ],
            ] as const) {
                await ctx.writeJson('input.json', {
                    type: 'object',
                    properties: { ...others, b: { $ref: url } },
                });
                const fake = fakeFetch({
                    redirects: {},
                    schemas: { [url]: JSON.stringify(schema) },
                });
                try {
                    await expect(
                        geneverFile(ctx.resolve('input.json'), { check: false })
                    ).to.be.rejectedWith(GeneverLoadError, message);
                } finally {
                    fake.restore();
                }
            }
        });

        withTmpDir.test('does not follow redirects to files', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/a.json': 'file:///etc/passwd' },
                schemas: {},
            });
            try {
                await expect(
                    generateFor(ctx, 'https://example.test/a.json', ['example.test'])
                ).to.be.rejectedWith(GeneverLoadError, /redirected to a file: URI/v);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('does not follow redirects forever', async ctx => {
            const fake = fakeFetch({
                redirects: { 'https://example.test/a.json': 'https://example.test/a.json' },
                schemas: {},
            });
            try {
                await expect(
                    generateFor(ctx, 'https://example.test/a.json', ['example.test'])
                ).to.be.rejectedWith(GeneverLoadError, /too many redirects/v);
            } finally {
                fake.restore();
            }
        });

        withTmpDir.test('a server, and its relative references', async ctx => {
            const server = await startSchemaServer();
            const { host } = new URL(server.url);
            try {
                await ctx.writeJson('input.json', { $ref: `${server.url}/remote.json` });
                await geneverFile(ctx.resolve('input.json'), {
                    check: false,
                    output: ctx.resolve('input.ts'),
                    fetch: [host],
                });

                expectTypes(await ctx.read('input.ts'), { Remote2: '`rem_${string}`' });
            } finally {
                await server.close();
            }
        });

        withTmpDir.test('something that is not a host', async ctx => {
            await expect(
                generateFor(ctx, 'https://example.test/a.json', ['https://example.test'])
            ).to.be.rejectedWith(TypeError, 'Not a host: "https://example.test"');
        });
    });

    suite('can not load', () => {
        // Each `$ref`, and the name of the error that caused the failure, if there was one
        const unloadable = {
            'a file that is not JSON': ['./broken.json', 'SyntaxError'],
            // Only a name that ends in `.yaml` or `.yml` is YAML
            'a JSON file with .yaml inside its name': ['./broken.yaml.json', 'SyntaxError'],
            'a file that is not a schema': ['./array.json', null],
            'an unsupported scheme': ['ftp://example.test/schema.json', null],
        } as const;
        for (const [name, [ref, causeName]] of Object.entries(unloadable)) {
            withTmpDir.test(name, async ctx => {
                await writeFile(ctx.resolve('input.json'), JSON.stringify({ $ref: ref }));
                await writeFile(ctx.resolve('broken.json'), '{ not json');
                await writeFile(ctx.resolve('broken.yaml.json'), '{ not json');
                await writeFile(ctx.resolve('array.json'), '[]');

                const thrown: unknown = await expect(
                    geneverFile(ctx.resolve('input.json'), {
                        check: false,
                        output: ctx.resolve('input.ts'),
                    })
                ).to.be.rejectedWith(GeneverLoadError);
                const { cause } = thrown as { cause?: Error };
                expect(cause?.name).to.equal(causeName ?? undefined);
            });
        }

        withTmpDir.test('a file that identifies as another file loaded', async ctx => {
            await ctx.writeJson('input.json', {
                type: 'object',
                properties: { a: { $ref: 'a.json' }, b: { $ref: 'b.json' } },
            });
            await ctx.writeJson('a.json', { type: 'string' });
            await ctx.writeJson('b.json', { $id: 'a.json', type: 'number' });

            const thrown: unknown = await expect(
                geneverFile(ctx.resolve('input.json'), {
                    check: false,
                    output: ctx.resolve('input.ts'),
                })
            ).to.be.rejectedWith(GeneverLoadError);
            const a = pathToFileURL(ctx.resolve('a.json')).href;
            const b = pathToFileURL(ctx.resolve('b.json')).href;
            expect(thrown).to.include({
                message: `Could not load "${b}": it identifies as "${a}", as a schema in "${a}" does (at #/properties/b/$ref)`,
                pointer: '#/properties/b/$ref',
            });
        });

        withTmpDir.test('a file that identifies as the input', async ctx => {
            await ctx.writeJson('input.json', { $ref: 'a.json' });
            await ctx.writeJson('a.json', { $id: 'input.json', type: 'string' });

            await expect(
                geneverFile(ctx.resolve('input.json'), {
                    check: false,
                    output: ctx.resolve('input.ts'),
                })
            ).to.be.rejectedWith(GeneverLoadError, /it identifies as ".*\/input\.json"/v);
        });

        withTmpDir.test('a URL, with fetch disabled', async ctx => {
            const server = await startSchemaServer();
            try {
                await writeFile(
                    ctx.resolve('input.json'),
                    JSON.stringify({ $ref: `${server.url}/remote.json` })
                );

                await expect(
                    geneverFile(ctx.resolve('input.json'), {
                        check: false,
                        output: ctx.resolve('input.ts'),
                        fetch: false,
                    })
                ).to.be.rejectedWith(GeneverLoadError, /disabled/v);
            } finally {
                await server.close();
            }
        });

        withTmpDir.test('a URL that is not found', async ctx => {
            const server = await startSchemaServer();
            try {
                await writeFile(
                    ctx.resolve('input.json'),
                    JSON.stringify({ properties: { a: { $ref: `${server.url}/missing.json` } } })
                );

                const thrown: unknown = await expect(
                    geneverFile(ctx.resolve('input.json'), {
                        check: false,
                        output: ctx.resolve('input.ts'),
                        strict: false,
                    })
                ).to.be.rejectedWith(GeneverLoadError, /404/v);
                expect(thrown).to.have.property('pointer', '#/properties/a/$ref');
                expect(thrown).to.have.property(
                    'referencedFrom',
                    pathToFileURL(ctx.resolve('input.json')).href
                );
                expect(thrown).not.to.have.property('cause');
            } finally {
                await server.close();
            }
        });

        withTmpDir.test('a file the input references', async ctx => {
            await ctx.writeJson('input.json', { $ref: './missing.json' });

            const thrown: unknown = await expect(
                geneverFile(ctx.resolve('input.json'), {
                    check: false,
                    output: ctx.resolve('input.ts'),
                })
            ).to.be.rejectedWith(GeneverLoadError);
            // Says why, and names no file it was referenced from, as the pointer is into the input
            const missing = pathToFileURL(ctx.resolve('missing.json')).href;
            expect((thrown as Error).message).to.equal(
                `Could not load "${missing}": Error: ENOENT: no such file or directory, open '${ctx.resolve('missing.json')}' (at #/$ref)`
            );
        });

        withTmpDir.test('a file that a loaded file references', async ctx => {
            await ctx.writeJson('input.json', { $ref: './a.json' });
            await ctx.writeJson('a.json', { properties: { b: { $ref: './missing.json' } } });

            const thrown: unknown = await expect(
                geneverFile(ctx.resolve('input.json'), {
                    check: false,
                    output: ctx.resolve('input.ts'),
                    strict: false,
                })
            ).to.be.rejectedWith(GeneverLoadError, /referenced from ".*\/a\.json"/v);
            expect(thrown).to.have.property('pointer', '#/properties/b/$ref');
            expect(thrown).to.have.property(
                'referencedFrom',
                pathToFileURL(ctx.resolve('a.json')).href
            );
        });
    });

    withTmpDir.test('a file that does not exist', async ctx => {
        const thrown: unknown = await expect(
            geneverFile(data('missing.json'), { check: false, output: ctx.resolve('missing.ts') })
        ).to.be.rejectedWith(GeneverLoadError);
        expect((thrown as Error).cause).to.have.property('code', 'ENOENT');
    });

    withTmpDir.test('loads again after a failure', async ctx => {
        await expect(
            geneverFile(data('missing.json'), { check: false, output: ctx.resolve('missing.ts') })
        ).to.be.rejectedWith(GeneverLoadError);

        expect(await generateTo(data('no-defs.json'), ctx.resolve('no-defs.ts'))).to.contain(
            'Tree'
        );
    });
});
