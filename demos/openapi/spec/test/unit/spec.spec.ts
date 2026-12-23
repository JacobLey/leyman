import type { OpenAPIV3_1 } from 'openapi-types';
import SwaggerParser from '@apidevtools/swagger-parser';
import { expect } from '@leyman/expect';
import { formatText } from 'format-file';
import { genever, parseYaml } from 'genever';
import { suite, test } from 'mocha-chain';
import fileContent from '#internal/file-content.js';
import { spec } from '#internal/spec.js';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

interface Operation {
    readonly operationId?: string;
    readonly parameters?: readonly { readonly name: string; readonly in: string }[];
    readonly security?: readonly Record<string, readonly string[]>[];
    readonly requestBody?: unknown;
    readonly responses: Record<string, unknown>;
}

/**
 * List the spec's operations.
 *
 * @returns Every operation in the spec, with its method
 */
const operations = (): { readonly method: string; readonly operation: Operation }[] =>
    Object.values(
        spec.paths as Record<string, Partial<Record<(typeof methods)[number], Operation>>>
    ).flatMap(path =>
        methods
            .filter(method => path[method] !== undefined)
            .map(method => ({ method, operation: path[method]! }))
    );

suite('spec', () => {
    test('Is a valid OpenAPI 3.1 document, with every $ref resolving', async () => {
        // The parser dereferences in place, so it gets a copy
        // Juniper's JSON Schema types and openapi-types' differ in detail (e.g. `const` tuples), so it is cast once
        await SwaggerParser.validate(structuredClone(spec) as unknown as OpenAPIV3_1.Document);
    });

    test('Names every operation', () => {
        const ids = operations().map(({ operation }) => operation.operationId);

        expect(ids).to.deep.equal(['listNotes', 'createNote', 'getNote']);
    });

    test('Requires a bearer token for every operation, with a scope to read or write', () => {
        const scopes: Readonly<Record<string, string>> = { get: 'notes:read', post: 'notes:write' };
        for (const { method, operation } of operations()) {
            expect(operation.security).to.deep.equal([{ bearer: [scopes[method]] }]);
            expect(operation.responses).to.have.property('401');
            expect(operation.responses).to.have.property('403');
        }
    });

    test('Defines the security scheme operations use', () => {
        expect(spec.components.securitySchemes.bearer).to.deep.equal({
            type: 'http',
            scheme: 'bearer',
        });
    });

    test('Answers a request that does not match with 400', () => {
        for (const { operation } of operations()) {
            expect(operation.responses).to.have.property('400');
        }
    });

    test('Documents 413 on every operation with a body, which the servers limit', () => {
        const withBody = operations().filter(
            ({ operation }) => operation.requestBody !== undefined
        );

        expect(withBody).to.have.length.greaterThan(0);
        for (const { operation } of withBody) {
            expect(operation.responses).to.have.property('413');
        }
    });

    test('Takes an Idempotency-Key only on writes, documenting its 409 and 422', () => {
        for (const { method, operation } of operations()) {
            const hasKey = (operation.parameters ?? []).some(
                parameter => parameter.in === 'header' && parameter.name === 'Idempotency-Key'
            );
            expect(hasKey).to.equal(method === 'post');
        }
        const writes = operations().filter(({ method }) => method === 'post');
        expect(writes).to.have.length.greaterThan(0);
        for (const { operation } of writes) {
            expect(operation.responses).to.have.property('409');
            expect(operation.responses).to.have.property('422');
        }
    });

    test("Takes a list's nextCursor as its cursor, as it is", () => {
        const noteList = spec.components.schemas.NoteList;
        const cursor = spec.paths['/notes'].get.parameters.find(({ name }) => name === 'cursor');

        expect(cursor?.schema).to.have.all.keys('type', 'minLength', 'maxLength', 'pattern');
        expect(noteList?.properties?.nextCursor).to.include(cursor?.schema);
        // The last page has none
        expect(noteList?.required).to.deep.equal(['items']);
    });

    test('Writes the spec to openapi.json and notes.openapi.yaml, the same document', () => {
        const [json, yaml] = fileContent;

        expect(json).to.deep.equal({ filePath: './openapi.json', content: spec });
        expect(yaml.filePath).to.equal('./notes.openapi.yaml');
        expect(parseYaml(yaml.content)).to.deep.equal(spec);
    });

    test("Writes genever's types beside notes.openapi.yaml, for tools that can't run the content mapper", async () => {
        const [, yaml, sidecar] = fileContent;

        expect(sidecar).to.deep.equal({
            filePath: './notes.openapi.d.yaml.ts',
            content: await formatText(
                genever(parseYaml(yaml.content), { parameterDefaults: true }),
                {
                    ext: '.ts',
                }
            ),
        });
    });
});
