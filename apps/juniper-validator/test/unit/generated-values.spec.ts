import type { Context } from 'mocha';
import type { Schema } from 'juniper';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import {
    arraySchema,
    defineRecursive,
    enumSchema,
    mergeSchema,
    numberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeValidator } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';
import { suite, test } from 'mocha-chain';

const options = { numRuns: 100, seed: 42 };

const user = objectSchema({
    properties: {
        name: stringSchema().minLength(1),
        email: stringSchema().format('email'),
        age: numberSchema().type('integer').minimum(0),
    },
    required: ['name', 'email'],
});

interface Tree {
    children: Tree[];
    value: number;
}

const schemas: Readonly<Record<string, Schema<unknown>>> = {
    user,
    'closed object': objectSchema({
        properties: { a: stringSchema() },
        additionalProperties: false,
    }),
    'typed additional properties': objectSchema({
        properties: { a: stringSchema() },
        additionalProperties: numberSchema(),
    }),
    'formats and patterns': objectSchema({
        properties: {
            at: stringSchema().format('date-time'),
            id: stringSchema().format('uuid'),
            url: stringSchema().format('uri'),
            slug: stringSchema().startsWith('a').contains('b').endsWith('c'),
        },
    }),
    tuple: tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema()),
    'unique items': arraySchema(numberSchema().type('integer')).uniqueItems(true),
    enum: enumSchema({ enum: ['a', 1, null] }),
    anyOf: mergeSchema().anyOf([numberSchema(), stringSchema().nullable()]),
    oneOf: mergeSchema().oneOf([numberSchema().minimum(0), numberSchema().maximum(5)]),
    recursion: defineRecursive<Tree>('Tree', self =>
        objectSchema({
            properties: { value: numberSchema(), children: arraySchema(self) },
            required: ['value', 'children'],
        })
    ),
};

suite('Generated values', () => {
    for (const [name, schema] of Object.entries(schemas)) {
        test(`Accepts every value of ${name}`, async () => {
            const validator = makeValidator(schema);
            await fc.assert(
                fc.asyncProperty(makeArbitrary(schema), value => validator.is(value)),
                options
            );
        });
    }

    // Juniper-arbitrary has no `idn-` checks of its own, so its generators alone keep these valid.
    // Thousands of values, as about 1 in 1000 drawn by its plain `hostname` generator is invalid.
    const idnSchemas: Readonly<Record<string, readonly [Schema<string>, number]>> = {
        'idn-hostname': [stringSchema().format('idn-hostname'), 5000],
        'idn-hostname of 6 to 100 characters': [
            stringSchema().format('idn-hostname').minLength(6).maxLength(100),
            1000,
        ],
        'idn-email': [stringSchema().format('idn-email'), 5000],
        'idn-email of 6 to 100 characters': [
            stringSchema().format('idn-email').minLength(6).maxLength(100),
            1000,
        ],
    };
    for (const [name, [schema, numRuns]] of Object.entries(idnSchemas)) {
        test(`Accepts every value of ${name}, out of thousands`, function (this: Context) {
            this.timeout(10_000);
            const validator = makeValidator(schema, { formats: idnFormats });
            const values = fc.sample(makeArbitrary(schema), { numRuns, seed: 7 });
            expect(values.filter(value => !validator.is(value))).to.deep.equal([]);
        });
    }

    test('Validating returns the value it was given', async () => {
        const validator = makeValidator(user);
        await fc.assert(
            fc.asyncProperty(makeArbitrary(user), value => {
                expect(validator.validate(value)).to.deep.equal({ value });
            }),
            options
        );
    });

    test('Assigns a missing property its own path, on any value', async () => {
        const validator = makeValidator(user);
        await fc.assert(
            fc.asyncProperty(makeArbitrary(user), ({ email: _email, ...value }) => {
                const issues = validator.validate(value).issues ?? [];
                expect(issues.map(issue => issue.path)).to.deep.equal([['email']]);
            }),
            options
        );
    });
});
