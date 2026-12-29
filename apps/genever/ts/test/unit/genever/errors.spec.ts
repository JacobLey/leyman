import type { ErrorCase } from '@leyman/genever-test-vectors';
import { assert, expect } from '@leyman/expect';
import { invalidSchemas, strictSchemas, unsupportedSchemas } from '@leyman/genever-test-vectors';
import {
    genever,
    GeneverError,
    GeneverInvalidSchemaError,
    geneverSource,
    GeneverStrictModeError,
    GeneverUnsupportedError,
} from 'genever';
import { suite, test } from 'mocha-chain';

suite('errors', () => {
    suite('error details', () => {
        const invalid = { type: 'object', properties: { a: { type: 'foo' } } };

        test('extends GeneverError', () => {
            expect(() => genever(invalid)).to.throw(GeneverError);
        });

        test('has a name', () => {
            expect(() => genever(invalid))
                .to.throw(GeneverInvalidSchemaError)
                .with.property('name', 'GeneverInvalidSchemaError');
        });

        test('has a pointer to the problem', () => {
            expect(() => genever(invalid))
                .to.throw(GeneverInvalidSchemaError)
                .with.property('pointer', '#/properties/a/type');
        });

        for (const key of ['a/b~c', '', 'a b%é"#[]', '\u{1F600}', "-._~!$&'()*+,;=:@?"]) {
            test(`the pointer is a $ref to the same schema, for ${JSON.stringify(key)}`, () => {
                // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
                const { pointer } = assert.throws(() => {
                    genever({ type: 'object', properties: { [key]: { type: 'date' } } });
                }) as unknown as GeneverError;
                expect(pointer).to.match(/\/type$/v);
                const propertyPointer = pointer.slice(0, -'/type'.length);

                const { names } = geneverSource({
                    type: 'object',
                    properties: { [key]: { type: 'string' }, r: { $ref: propertyPointer } },
                });
                // The referenced property is a named type, at the same pointer
                expect(names.map(name => name.pointer)).to.include(propertyPointer);
            });
        }
    });

    suite('strict mode reports every mistake', () => {
        const strictError = (schema: unknown): GeneverStrictModeError => {
            // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
            const error = assert.throws(() => genever(schema)) as unknown;
            assert(error instanceof GeneverStrictModeError);
            return error;
        };

        test('in the order found, with the first as the error', () => {
            const error = strictError({
                type: 'object',
                properties: {
                    b: { type: 'string', minLenght: 1 },
                    a: { type: 'number', maxLength: 2 },
                },
                required: ['c'],
            });

            expect(error.violations).to.deep.equal([
                {
                    message: '"maxLength" only applies to type "string", not "number"',
                    pointer: '#/properties/a/maxLength',
                },
                { message: 'Unknown keyword "minLenght"', pointer: '#/properties/b/minLenght' },
                {
                    message: 'Required property "c" is not in "properties"',
                    pointer: '#/required',
                },
            ]);
            expect(error.pointer).to.equal('#/properties/a/maxLength');
            expect(error.message).to.equal(
                [
                    '"maxLength" only applies to type "string", not "number" (at #/properties/a/maxLength)',
                    'and 2 more:',
                    '- Unknown keyword "minLenght" (at #/properties/b/minLenght)',
                    '- Required property "c" is not in "properties" (at #/required)',
                ].join('\n')
            );
        });

        test('each once, though its schema is converted for each way back to it', () => {
            const { violations } = strictError({
                $ref: '#/$defs/A',
                $defs: {
                    A: { anyOf: [{ $ref: '#/$defs/B' }, { $ref: '#/$defs/C' }] },
                    B: { anyOf: [{ $ref: '#/$defs/A' }, { type: 'string', foo: 1 }] },
                    C: { anyOf: [{ $ref: '#/$defs/B' }, { type: 'number' }] },
                },
            });

            expect(violations.map(({ pointer }) => pointer)).to.deep.equal([
                ...new Set(violations.map(({ pointer }) => pointer)),
            ]);
            expect(violations).to.deep.include({
                message: 'Unknown keyword "foo"',
                pointer: '#/$defs/B/anyOf/1/foo',
            });
        });

        test('leaving out that no value is valid, as of a mistake inside', () => {
            const { violations } = strictError({
                type: 'object',
                properties: { a: { type: 'string', minLength: 3, maxLength: 2 } },
                required: ['a'],
            });

            expect(violations.map(({ pointer }) => pointer)).to.deep.equal(['#/properties/a']);
        });

        test('up to 20 in the message', () => {
            const error = strictError({
                type: 'object',
                properties: Object.fromEntries(
                    Array.from({ length: 25 }, (_, i) => [`p${i}`, { type: 'string', foo: i }])
                ),
            });

            expect(error.violations).to.have.lengthOf(25);
            const lines = error.message.split('\n');
            expect(lines).to.have.lengthOf(22);
            expect(lines[1]).to.equal('and 24 more:');
            expect(lines.at(-1)).to.equal('- 5 others');
        });

        test('until one that stops it', () => {
            const error = strictError({
                type: 'object',
                properties: { a: { type: 'string', foo: 1 }, b: { type: 'date' }, c: { bar: 1 } },
            });

            expect(error.violations).to.deep.equal([
                { message: 'Unknown keyword "foo"', pointer: '#/properties/a/foo' },
            ]);
            expect(() =>
                genever({ type: 'object', properties: { a: { type: 'date' }, b: { foo: 1 } } })
            ).to.throw(GeneverInvalidSchemaError);
        });
    });

    suite('allowKeywords', () => {
        test('allows unknown keywords in strict mode', () => {
            const schema = { type: 'string', tsEnumNames: [], markdownDescription: 'a', foo: 1 };

            expect(() => genever(schema, { allowKeywords: ['markdownDescription', 'tsEnumNames'] }))
                .to.throw(GeneverStrictModeError)
                .with.property('message', 'Unknown keyword "foo" (at #/foo)');
            expect(
                genever(schema, { allowKeywords: ['foo', 'markdownDescription', 'tsEnumNames'] })
            ).to.equal(genever(schema, { strict: false }));
        });

        test('leaves the keywords genever knows checked', () => {
            expect(() =>
                genever({ type: 'number', maxLength: 1 }, { allowKeywords: ['maxLength'] })
            ).to.throw(GeneverStrictModeError);
        });
    });

    /**
     * Expect each case to throw its kind of error, at its pointer.
     *
     * @param cases - schemas genever rejects
     * @param errorClass - the error they throw
     */
    const expectErrors = (
        cases: Readonly<Record<string, ErrorCase>>,
        errorClass: typeof GeneverInvalidSchemaError | typeof GeneverStrictModeError
    ): void => {
        for (const [name, { schema, options, pointer }] of Object.entries(cases)) {
            test(name, () => {
                // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
                const error = assert.throws(() => genever(schema, options)) as unknown;
                expect(error).to.be.instanceOf(errorClass);
                expect(error).to.include({ name: errorClass.name, pointer });
            });
        }
    };

    suite('invalid schema', () => {
        expectErrors(invalidSchemas, GeneverInvalidSchemaError);
    });

    suite('strict mode', () => {
        expectErrors(strictSchemas, GeneverStrictModeError);

        for (const [name, { schema, options }] of Object.entries(strictSchemas)) {
            test(`${name} is accepted with strict mode off`, () => {
                expect(() => genever(schema, { ...options, strict: false })).not.to.throw();
            });
        }

        test('a discriminator mapping to a component name with ~ or % resolves', () => {
            const pet = {
                type: 'object',
                properties: { kind: { type: 'string' } },
                required: ['kind'],
            };
            expect(() =>
                genever({
                    openapi: '3.1.0',
                    info: { title: 'API', version: '1.0.0' },
                    components: {
                        schemas: {
                            'a~0%b': pet,
                            Pet: {
                                ...pet,
                                discriminator: { propertyName: 'kind', mapping: { a: 'a~0%b' } },
                            },
                        },
                    },
                })
            ).not.to.throw();
        });

        test('extension keywords are allowed', () => {
            expect(() => genever({ type: 'string', 'x-foo': 1 })).not.to.throw();
        });

        test('number keywords apply to integers', () => {
            expect(() => genever({ type: 'integer', minimum: 0 })).not.to.throw();
        });
    });

    suite('unsupported', () => {
        expectErrors(unsupportedSchemas, GeneverUnsupportedError);
    });

    suite('beyond the test vectors', () => {
        const openApi = (schemas: Readonly<Record<string, unknown>>): unknown => ({
            openapi: '3.1.0',
            info: { title: 'API', version: '1.0.0' },
            components: { schemas },
        });
        const rejected: readonly (readonly [
            name: string,
            schema: unknown,
            errorClass: typeof GeneverInvalidSchemaError | typeof GeneverStrictModeError,
            pointer: string,
            message: string,
        ])[] = [
            [
                'a null schema',
                { type: 'array', items: null },
                GeneverInvalidSchemaError,
                '#/items',
                'Must be an object',
            ],
            [
                'a count that is a string',
                { type: 'array', minItems: '1' },
                GeneverInvalidSchemaError,
                '#/minItems',
                'Must be a non-negative integer',
            ],
            [
                'a negative maxLength',
                { type: 'string', maxLength: -1 },
                GeneverInvalidSchemaError,
                '#/maxLength',
                'Must be a non-negative integer',
            ],
            [
                'a bound that is NaN',
                { type: 'number', minimum: Number.NaN },
                GeneverInvalidSchemaError,
                '#/minimum',
                'Must be a number',
            ],
            [
                'an unknown type among known ones',
                { type: ['string', 'foo'] },
                GeneverInvalidSchemaError,
                '#/type',
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string',
            ],
            [
                'a pattern only valid without Unicode mode',
                { type: 'string', pattern: String.raw`\a` },
                GeneverInvalidSchemaError,
                '#/pattern',
                String.raw`Invalid regular expression "\a"`,
            ],
            [
                'a discriminator without a propertyName',
                openApi({ Pet: { type: 'object', discriminator: {} } }),
                GeneverInvalidSchemaError,
                '#/components/schemas/Pet/discriminator/propertyName',
                'discriminator must have a propertyName',
            ],
            [
                'minProperties greater than maxProperties',
                { type: 'object', minProperties: 3, maxProperties: 2 },
                GeneverStrictModeError,
                '#',
                '"minProperties" or "required" need more properties than "maxProperties" allows, so no value is valid',
            ],
            [
                'more required properties than maxProperties',
                {
                    type: 'object',
                    properties: { a: {}, b: {}, c: {} },
                    required: ['a', 'b', 'c', 'a'],
                    maxProperties: 2,
                },
                GeneverStrictModeError,
                '#',
                '"minProperties" or "required" need more properties than "maxProperties" allows, so no value is valid',
            ],
            [
                'minProperties more than the properties allowed',
                {
                    type: 'object',
                    properties: { a: {} },
                    additionalProperties: false,
                    minProperties: 2,
                },
                GeneverStrictModeError,
                '#',
                '"minProperties" is more than the properties allowed, so no value is valid',
            ],
            [
                'a keyword for none of several types',
                { type: ['number', 'boolean'], maxLength: 1 },
                GeneverStrictModeError,
                '#/maxLength',
                '"maxLength" only applies to type "string", not "number", "boolean"',
            ],
            [
                'format of a type without formats',
                { type: ['object', 'boolean'], format: 'int64' },
                GeneverStrictModeError,
                '#/format',
                '"format" only applies to type "string" or "number", not "object", "boolean"',
            ],
            [
                'format without a type',
                { format: 'email' },
                GeneverStrictModeError,
                '#/format',
                '"format" only applies to type "string" or "number", but the schema has no type',
            ],
            [
                'minContains greater than maxContains',
                { type: 'array', contains: {}, minContains: 3, maxContains: 2 },
                GeneverStrictModeError,
                '#',
                '"minContains" is greater than "maxContains", so no value is valid',
            ],
            [
                'maxContains 0, below the default minContains of 1',
                { type: 'array', contains: {}, maxContains: 0 },
                GeneverStrictModeError,
                '#',
                '"minContains" is greater than "maxContains", so no value is valid',
            ],
            [
                'minItems beyond the prefixItems, with items false',
                { type: 'array', prefixItems: [{}], items: false, minItems: 2 },
                GeneverStrictModeError,
                '#',
                '"minItems" is greater than the number of "prefixItems", and "items" is false, so no value is valid',
            ],
            [
                'maxItems less than the items of an array',
                { type: 'array', items: [{}, {}], maxItems: 1 },
                GeneverStrictModeError,
                '#',
                '"maxItems" is less than the number of "items", so the last are never valid',
            ],
            [
                'no integer between the bounds',
                { type: 'integer', minimum: 1.2, maximum: 1.7 },
                GeneverStrictModeError,
                '#',
                'The minimum and maximum allow no integer, so no value is valid',
            ],
            [
                'an exclusiveMaximum tighter than maximum',
                { type: 'number', minimum: 4, maximum: 5, exclusiveMaximum: 3 },
                GeneverStrictModeError,
                '#',
                'The minimum and maximum allow no number, so no value is valid',
            ],
            [
                'an exclusiveMinimum tighter than minimum',
                { type: 'number', minimum: 1, exclusiveMinimum: 5, maximum: 4 },
                GeneverStrictModeError,
                '#',
                'The minimum and maximum allow no number, so no value is valid',
            ],
            [
                'equal bounds, one exclusive',
                { type: 'number', minimum: 2, exclusiveMaximum: 2 },
                GeneverStrictModeError,
                '#',
                'The minimum and maximum allow no number, so no value is valid',
            ],
            [
                'an OpenAPI version other than 3.0 and 3.1',
                { openapi: '3.2.0', info: { title: 'API', version: '1.0.0' } },
                GeneverUnsupportedError,
                '#/openapi',
                'Only OpenAPI 3.0 and 3.1 documents are supported, found "3.2.0"',
            ],
            [
                'a minProperties that is not a count',
                { type: 'object', minProperties: 'x' },
                GeneverInvalidSchemaError,
                '#/minProperties',
                'Must be a non-negative integer',
            ],
            [
                'a negative maxProperties',
                { type: 'object', maxProperties: -1 },
                GeneverInvalidSchemaError,
                '#/maxProperties',
                'Must be a non-negative integer',
            ],
            [
                'a minContains that is not a count',
                { type: 'array', contains: {}, minContains: 'a' },
                GeneverInvalidSchemaError,
                '#/minContains',
                'Must be a non-negative integer',
            ],
            [
                'a maxContains that is not a count',
                { type: 'array', contains: {}, maxContains: 'a' },
                GeneverInvalidSchemaError,
                '#/maxContains',
                'Must be a non-negative integer',
            ],
            [
                'a bad keyword in additionalProperties',
                { type: 'object', additionalProperties: { type: 'string', minLength: -1 } },
                GeneverInvalidSchemaError,
                '#/additionalProperties/minLength',
                'Must be a non-negative integer',
            ],
            [
                'a bad keyword in propertyNames',
                { type: 'object', propertyNames: { minLength: -1 } },
                GeneverInvalidSchemaError,
                '#/propertyNames/minLength',
                'Must be a non-negative integer',
            ],
            [
                'a bad keyword in not',
                { type: 'string', not: { minLength: -1 } },
                GeneverInvalidSchemaError,
                '#/not/minLength',
                'Must be a non-negative integer',
            ],
            [
                'a discriminator without a propertyName in plain JSON Schema',
                { type: 'object', discriminator: {} },
                GeneverInvalidSchemaError,
                '#/discriminator/propertyName',
                'discriminator must have a propertyName',
            ],
            [
                'dependentRequired of something other than names',
                { type: 'object', dependentRequired: { a: { type: 'object' } } },
                GeneverInvalidSchemaError,
                '#/dependentRequired/a',
                'Must be an array of strings',
            ],
            [
                'an OpenAPI keyword in plain JSON Schema',
                { type: 'string', example: 'x' },
                GeneverStrictModeError,
                '#/example',
                'Unknown keyword "example"',
            ],
        ];
        for (const [name, schema, errorClass, pointer, message] of rejected) {
            test(`rejects ${name}`, () => {
                // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
                const error = assert.throws(() => genever(schema)) as unknown;
                expect(error).to.be.instanceOf(errorClass);
                expect(error).to.include({ pointer, message: `${message} (at ${pointer})` });
            });
        }

        const accepted: Readonly<Record<string, unknown>> = {
            'minProperties equal to maxProperties': {
                type: 'object',
                minProperties: 2,
                maxProperties: 2,
            },
            'minProperties beyond the properties, with patternProperties': {
                type: 'object',
                properties: { a: {} },
                patternProperties: { '^x': {} },
                additionalProperties: false,
                minProperties: 2,
            },
            'minLength equal to maxLength': { type: 'string', minLength: 2, maxLength: 2 },
            'minContains equal to maxContains': {
                type: 'array',
                contains: {},
                minContains: 2,
                maxContains: 2,
            },
            'minContains and maxContains without contains': {
                type: 'array',
                minContains: 3,
                maxContains: 2,
            },
            'a number between fractions': { type: 'number', minimum: 1.2, maximum: 1.7 },
            'keywords that change no type': {
                $vocabulary: {},
                $recursiveAnchor: true,
                type: 'string',
                readOnly: true,
                writeOnly: false,
            },
        };
        for (const [name, schema] of Object.entries(accepted)) {
            test(`accepts ${name}`, () => {
                expect(() => genever(schema)).not.to.throw();
            });
        }

        test('a boolean minimum, even in OpenAPI 3.0', () => {
            // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
            const error = assert.throws(() =>
                genever({ type: 'number', minimum: true }, { openApi30: true })
            ) as unknown;
            expect(error).to.be.instanceOf(GeneverInvalidSchemaError);
            expect(error).to.include({
                pointer: '#/minimum',
                message: 'Must be a number (at #/minimum)',
            });
        });

        test('$recursiveRef is unsupported, even outside strict mode', () => {
            // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
            const error = assert.throws(() =>
                genever({ $recursiveRef: '#' }, { strict: false })
            ) as unknown;
            expect(error).to.be.instanceOf(GeneverUnsupportedError);
            expect(error).to.include({
                pointer: '#/$recursiveRef',
                message: '"$recursiveRef" is not supported (at #/$recursiveRef)',
            });
        });
    });

    suite('messages', () => {
        // The test vectors are shared with genever for Go, whose messages are its own, so they hold no messages
        const messages: Readonly<Record<string, string>> = {
            'schema is not an object': 'Must be an object (at #/items)',
            'schema is an array': 'Must be an object (at #)',
            'type is empty':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/type)',
            'type is unknown':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/type)',
            'enum is not an array': 'enum must be an array (at #/enum)',
            'allOf is empty': 'Must be a non-empty array of schemas (at #/allOf)',
            'anyOf is not an array': 'Must be a non-empty array of schemas (at #/anyOf)',
            'properties is not an object': 'Must be an object (at #/properties)',
            'required is not strings': 'Must be an array of strings (at #/required)',
            'required is not an array': 'Must be an array of strings (at #/required)',
            'patternProperties is not an object': 'Must be an object (at #/patternProperties)',
            'pattern is not a string': 'pattern must be a string (at #/pattern)',
            'pattern is not a regular expression': 'Invalid regular expression "(" (at #/pattern)',
            'pattern sets flags for the rest': 'Invalid regular expression "(?i)a" (at #/pattern)',
            'property pattern is not a regular expression':
                'Invalid regular expression "(" (at #/patternProperties/()',
            'minItems is negative': 'Must be a non-negative integer (at #/minItems)',
            'minItems is not an integer': 'Must be a non-negative integer (at #/minItems)',
            '$ref is not a string': '$ref must be a string (at #/$ref)',
            '$ref does not resolve':
                '$ref "#/$defs/Missing" does not resolve to a schema in the document (at #/$ref)',
            '$ref through a primitive':
                '$ref "#/type/foo" does not resolve to a schema in the document (at #/$ref)',
            '$ref is not encoded': 'Invalid $ref "#/%E0%A4%A" (at #/$ref)',
            '$ref is not a URI': 'Invalid $ref "https://[" (at #/$ref)',
            '$ref names a missing anchor':
                '$ref "#missing" does not resolve to a schema in the document (at #/$ref)',
            '$id is not a string': '$id must be a URI without a fragment (at #/$id)',
            '$id has a fragment': '$id must be a URI without a fragment (at #/$defs/A/$id)',
            '$id is not a URI': '$id must be a URI without a fragment (at #/$defs/A/$id)',
            '$id declared twice':
                '"https://genever.invalid/a.json" is already declared at #/$defs/A (at #/$defs/B/$id)',
            'anchor declared twice':
                '"https://genever.invalid/genever-document#a" is already declared at #/$defs/A (at #/$defs/B/$anchor)',
            'anchor is not a name': 'Invalid anchor name (at #/$defs/A/$anchor)',
            'anchor is not a string': 'Invalid anchor name (at #/$defs/A/$anchor)',
            '$defs is not an object': 'Must be an object (at #/$defs)',
            'dependentRequired is not an object': 'Must be an object (at #/dependentRequired)',
            'nullable is not a boolean': 'nullable must be a boolean (at #/nullable)',
            'minLength is not an integer': 'Must be a non-negative integer (at #/minLength)',
            'maxItems is negative': 'Must be a non-negative integer (at #/maxItems)',
            'minimum is not a number': 'Must be a number (at #/minimum)',
            'exclusiveMaximum is not a number or boolean':
                'Must be a number or boolean (at #/exclusiveMaximum)',
            'paths is not an object': 'Must be an object (at #/paths)',
            'path item is not an object': 'Must be an object (at #/paths/~1a)',
            'operation is not an object': 'Must be an object (at #/paths/~1a/get)',
            'parameters is not an array':
                'parameters must be an array (at #/paths/~1a/get/parameters)',
            'parameter without a location':
                'A parameter needs a name, and "in" one of query, header, path, cookie (at #/paths/~1a/get/parameters/0)',
            'parameter content is not an object':
                'Must be an object (at #/paths/~1a/get/parameters/0/content)',
            'reference object to something not an object':
                'Must be an object (at #/components/parameters/P)',
            'reference objects only referring to each other':
                '$ref only refers to itself (at #/paths/~1a/$ref)',
            'reference object that does not resolve':
                '$ref "#/components/parameters/None" does not resolve to a schema in the document (at #/paths/~1a/get/parameters/0/$ref)',
            'request body is not an object': 'Must be an object (at #/paths/~1a/post/requestBody)',
            'response is not an object': 'Must be an object (at #/paths/~1a/get/responses/200)',
            'header is not an object':
                'Must be an object (at #/paths/~1a/get/responses/200/headers/X-A)',
            'operationId used twice':
                'operationId "x" is used by more than one operation (at #/paths/~1b/get/operationId)',
            'request body content is not an object':
                'Must be an object (at #/paths/~1a/post/requestBody/content)',
            'responses is not an object': 'Must be an object (at #/paths/~1a/get/responses)',
            'media type is not an object':
                'Must be an object (at #/paths/~1a/get/responses/200/content/application~1json)',
            'response headers is not an object':
                'Must be an object (at #/paths/~1a/get/responses/200/headers)',
            'property key with / and ~':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/a~1b~0c/type)',
            'property key that is empty':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties//type)',
            'property key that is percent-encoded':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/a%20b%25%C3%A9%22%23%5B%5D/type)',
            'property key of characters a fragment holds':
                "type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/-._~0!$&'()*+,;=:@?/type)",
            'path with characters to percent-encode':
                'Must be an object (at #/paths/~1a%20b~1%7Bid%7D)',
            'properties in code unit order':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/a/type)',
            'integer-like properties in code unit order':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/10/type)',
            'astral property before U+FF5E, in code unit order':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/properties/%F0%9F%98%80/type)',
            '$defs in code unit order':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/$defs/10/type)',
            '$id declared twice, in code unit order':
                '"https://genever.invalid/a.json" is already declared at #/$defs/A (at #/$defs/B/$id)',
            'patternProperties in code unit order':
                'Invalid regular expression "a(" (at #/patternProperties/a()',
            'dependentSchemas in code unit order':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/dependentSchemas/a/type)',
            'paths in code unit order': 'Must be an object (at #/paths/~1a)',
            'operationId used twice, in code unit order':
                'operationId "x" is used by more than one operation (at #/paths/~1b/get/operationId)',
            'responses in code unit order': 'Must be an object (at #/paths/~1a/get/responses/4XX)',
            'content in code unit order':
                'Must be an object (at #/paths/~1a/post/requestBody/content/application~1json)',
            'component schemas in code unit order':
                'type must be one of, or an array of, array, boolean, integer, null, number, object, string (at #/components/schemas/A/type)',
            'parameter schema reference, before responses':
                '$ref must be a string (at #/components/schemas/A/$ref)',
            'unknown keyword': 'Unknown keyword "foo" (at #/foo)',
            '$ref through definitions of only $id and $ref back to itself':
                '$ref "a.json" refers back to a schema it is part of, without a property or item in between, so it never matches (at #/$defs/B/$ref)',
            '$ref to the root of an OpenAPI document':
                'Unknown keyword "components" (at #/components)',
            'unknown keywords in code unit order': 'Unknown keyword "bar" (at #/bar)',
            'keyword draft-07 lacks':
                'Unknown keyword "unevaluatedProperties" (at #/unevaluatedProperties)',
            'keyword OpenAPI 3.0 lacks': 'Unknown keyword "prefixItems" (at #/prefixItems)',
            'keyword beside $ref in draft-07':
                'Keyword "maxLength" beside "$ref" is ignored in draft-07 (at #/properties/a/maxLength)',
            'discriminator mapping in code unit order':
                'discriminator mapping "a" refers to a schema that does not exist (at #/components/schemas/Pet/discriminator/mapping/a)',
            'OpenAPI 3.0 keyword': 'Unknown keyword "nullable" (at #/nullable)',
            'type keyword without a type':
                '"maxLength" only applies to type "string", but the schema has no type (at #/maxLength)',
            'keyword for another type':
                '"maxLength" only applies to type "string", not "number" (at #/maxLength)',
            'required property not declared':
                'Required property "b" is not in "properties" (at #/required)',
            'required property a $ref beside it does not declare':
                'Required property "b" is not in "properties" (at #/required)',
            'required property only a not declares':
                'Required property "b" is not in "properties" (at #/required)',
            'required property only a pattern no dialect reads declares':
                'Required property "b" is not in "properties" (at #/required)',
            'format of a type without formats':
                '"format" only applies to type "string" or "number", not "boolean" (at #/format)',
            'nullable beside an enum without null':
                '"nullable" has no effect, as the enum or const does not include null (at #/nullable)',
            'enum of null that is not nullable':
                "null is never valid, as it is not of the schema's type (at #)",
            'then without if': '"then" has no effect without "if" (at #/then)',
            'else without if': '"else" has no effect without "if" (at #/else)',
            'enum value of another type':
                "1 is never valid, as it is not of the schema's type (at #)",
            'const of another type': "1.5 is never valid, as it is not of the schema's type (at #)",
            'minLength greater than maxLength':
                '"minLength" is greater than "maxLength", so no value is valid (at #)',
            'minimum greater than maximum':
                'The minimum and maximum allow no number, so no value is valid (at #)',
            'minItems greater than maxItems':
                '"minItems" is greater than "maxItems", so no value is valid (at #)',
            'maxItems less than prefixItems':
                '"maxItems" is less than the number of "prefixItems", so the last are never valid (at #)',
            'required property that is never valid':
                'Required property "a" is never valid, so no value is valid (at #)',
            'minProperties more than additionalProperties of never allows':
                '"minProperties" is more than the properties allowed, so no value is valid (at #)',
            'minProperties more than unevaluatedProperties false allows':
                '"minProperties" is more than the properties allowed, so no value is valid (at #)',
            'minProperties more than unevaluatedProperties of never allows':
                '"minProperties" is more than the properties allowed, so no value is valid (at #)',
            'dependentRequired of a key the closed object rejects':
                'Property "a" is never valid, as it requires "b", which the object doesn\'t allow (at #/dependentRequired/a)',
            'dependentSchemas requiring a key the closed object rejects':
                'Property "a" is never valid, as its dependent schema requires a key the object doesn\'t allow (at #/dependentSchemas/a)',
            'required property a closed allOf member rejects':
                'Required property "b" is never valid, as another part of the schema doesn\'t allow it, so no value is valid (at #)',
            'required property of an allOf member the closed object rejects':
                'Required property "b" is never valid, as another part of the schema doesn\'t allow it, so no value is valid (at #)',
            'dependents of a closed object in code unit order':
                'Property "a" is never valid, as it requires "y", which the object doesn\'t allow (at #/dependentRequired/a)',
            'propertyNames, before minProperties of a closed object':
                'Unknown keyword "foo" (at #/propertyNames/foo)',
            'parameter schema, before components':
                'Unknown keyword "foo" (at #/paths/~1a/get/parameters/0/schema/foo)',
            'response header schema':
                'Unknown keyword "foo" (at #/paths/~1a/get/responses/200/headers/X-A/schema/foo)',
            'schema of other content than JSON':
                'Unknown keyword "foo" (at #/paths/~1a/post/requestBody/content/text~1plain/schema/foo)',
            '$ref to another document':
                'Only references within the same document are supported, found "other.json#/$defs/A" (at #/$ref)',
            '$ref to another document in a definition of only $id and $ref':
                'Only references within the same document are supported, found "other.json" (at #/$defs/B/$ref)',
            '$ref against a relative root $id':
                'Only references within the same document are supported, found "b.json" (at #/$ref)',
            $dynamicRef: '"$dynamicRef" is not supported (at #/$dynamicRef)',
        };

        const cases = { ...invalidSchemas, ...strictSchemas, ...unsupportedSchemas };

        /**
         * The rest of the message of a schema with several mistakes, of which the case is the first.
         */
        const others: Readonly<Record<string, readonly string[]>> = {
            '$ref through definitions of only $id and $ref back to itself': [
                '$ref "b.json" refers back to a schema it is part of, without a property or item in between, so it never matches (at #/$defs/A/$ref)',
            ],
            '$ref to the root of an OpenAPI document': [
                'Unknown keyword "info" (at #/info)',
                'Unknown keyword "openapi" (at #/openapi)',
                'Unknown keyword "paths" (at #/paths)',
            ],
            'unknown keywords in code unit order': ['Unknown keyword "foo" (at #/foo)'],
            'discriminator mapping in code unit order': [
                'discriminator mapping "b" refers to a schema that does not exist (at #/components/schemas/Pet/discriminator/mapping/b)',
            ],
            'dependents of a closed object in code unit order': [
                'Property "c" is never valid, as it requires "x", which the object doesn\'t allow (at #/dependentRequired/c)',
            ],
            'required property only a pattern no dialect reads declares': [
                '"patternProperties" only applies to type "object", not "array" (at #/anyOf/0/patternProperties)',
            ],
            'parameter schema, before components': [
                'Unknown keyword "foo" (at #/components/schemas/A/foo)',
            ],
        };

        const messageOf = (name: string): string => {
            const rest = others[name];
            return rest === undefined
                ? messages[name]!
                : [
                      messages[name],
                      `and ${rest.length} more:`,
                      ...rest.map(message => `- ${message}`),
                  ].join('\n');
        };

        test('every case has a message', () => {
            expect(Object.keys(messages)).to.have.members(Object.keys(cases));
        });

        for (const [name, { schema, options }] of Object.entries(cases)) {
            test(name, () => {
                // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
                const error = assert.throws(() => genever(schema, options)) as unknown;
                expect(error).to.be.instanceOf(GeneverError);
                expect((error as GeneverError).message).to.equal(messageOf(name));
            });
        }
    });
});
