/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import { expect } from '@leyman/expect';
import { genever } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';
import { jsDoc } from '#test/lib/js-doc.js';

/**
 * An object with one required string property.
 *
 * @param key - name of the property
 * @returns schema
 */
const objectOf = (key: string): unknown => ({
    type: 'object',
    properties: { [key]: { type: 'string' } },
    required: [key],
});

// An object whose properties and index signature can't share one object type, as `a` isn't a number
const split = {
    allOf: [objectOf('a'), { type: 'object', additionalProperties: { type: 'number' } }],
};

suite('printing', () => {
    test('a property name that is not an identifier is quoted', () => {
        expectGenerated(
            { type: 'object', properties: { 'a-': { type: 'string' } } },
            { Schema: '{ "a-"?: string }' }
        );
    });

    suite('index signatures that properties do not match', () => {
        test('are a separate object', () => {
            expectGenerated(split, { Schema: '{ a: string } & Record<string, number>' });
        });

        test('are each a separate object', () => {
            expectGenerated(
                {
                    allOf: [
                        { type: 'object', additionalProperties: { type: 'number' } },
                        { type: 'object', additionalProperties: { type: ['number', 'string'] } },
                    ],
                },
                { Schema: 'Record<string, number> & Record<string, number | string>' }
            );
        });

        test('are kept beside an index signature of unknown', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^x': true },
                    additionalProperties: true,
                },
                { Schema: 'Record<`x${string}`, unknown> & Record<string, unknown>' }
            );
        });
    });

    suite('parentheses around an intersection', () => {
        test('of a separated object', () => {
            expectGenerated(
                { type: 'array', items: split },
                { Schema: '({ a: string } & Record<string, number>)[]' }
            );
        });

        test('of templates', () => {
            expectGenerated(
                {
                    type: 'array',
                    items: { type: 'string', allOf: [{ pattern: '^a' }, { pattern: 'b$' }] },
                },
                { Schema: '(`a${string}` & `${string}b`)[]' }
            );
        });
    });

    suite('documentation', () => {
        test('a description and tags', () => {
            expect(
                jsDoc(genever({ type: 'string', description: 'A note', default: 'x' }), 'Schema')
            ).to.deep.equal({
                description: 'A note',
                tags: [{ name: 'default', text: '"x"' }],
            });
        });

        test('an empty description is no documentation', () => {
            expect(jsDoc(genever({ type: 'string', description: '' }), 'Schema')).to.equal(
                undefined
            );
        });

        test('the description of a property merged from allOf', () => {
            const source = genever({
                type: 'object',
                allOf: [
                    { properties: { a: { type: 'string' } } },
                    { properties: { a: { description: 'A' } } },
                ],
            });

            expect(jsDoc(source, 'Schema', 'a')).to.deep.equal({ description: 'A', tags: [] });
        });
    });
});
