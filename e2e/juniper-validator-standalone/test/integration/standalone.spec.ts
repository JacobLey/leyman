import type { Schema, SchemaType } from 'juniper';
import type { JuniperValidator } from 'juniper-validator';
import { readFile } from 'node:fs/promises';
import { expectTypeOf } from 'expect-type';
import * as spec from '@leyman/demo-openapi-spec';
import { expect } from '@leyman/expect';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';
import * as validators from '#generated/validators.js';
import { newNoteSchema } from '#generated/validators.js';

type Note = SchemaType<typeof spec.noteSchema>;

const note: Note = {
    id: '3f2c0a3e-6e8a-4a59-9c2b-1d2f3a4b5c6d',
    title: 'Groceries',
    body: 'Eggs, milk',
    createdAt: '2026-12-05T10:00:00Z',
};

const values: readonly unknown[] = [
    note,
    { title: 'Groceries', body: '' },
    { items: [note, { ...note, id: 'not a uuid' }] },
    { items: [] },
    { code: 'not_found', message: 'No such note' },
    { ...note, title: '' },
    { ...note, title: 'a'.repeat(201) },
    { ...note, body: 'NUL \0 inside' },
    { ...note, createdAt: 'yesterday' },
    { ...note, extra: true },
    { title: 'Missing body' },
    [],
    null,
    'note',
];

/**
 * The message `assert` throws for a value, or `null` when it passes.
 *
 * @param assert - assertion function
 * @param value - value to assert
 * @returns the error's message
 */
const assertMessage = (assert: (value: unknown) => void, value: unknown): string | null => {
    try {
        assert(value);
        return null;
    } catch (error) {
        return (error as Error).message;
    }
};

suite('Generated validators', () => {
    test('Exports a validator for each schema the spec exports', () => {
        expect(validators).to.have.all.keys(
            'errorSchema',
            'newNoteSchema',
            'noteListSchema',
            'noteSchema'
        );
    });

    test('Each validator is typed by its schema', () => {
        expectTypeOf(validators.noteSchema).toEqualTypeOf<JuniperValidator<Note>>();
        expectTypeOf(validators.noteListSchema).toEqualTypeOf<
            JuniperValidator<SchemaType<typeof spec.noteListSchema>>
        >();
        expectTypeOf(validators.errorSchema.is).guards.toEqualTypeOf<{
            code: string;
            message: string;
        }>();
    });

    test('assert narrows', () => {
        const value: unknown = { title: 'Groceries', body: 'Eggs' };
        newNoteSchema.assert(value);
        expectTypeOf(value).toEqualTypeOf<{ body: string; title: string }>();
        expect(value.title).to.equal('Groceries');
    });

    for (const [name, validator] of Object.entries(validators)) {
        suite(name, () => {
            const schema: Schema<unknown> = spec[name as keyof typeof validators];
            const runtime = makeValidator(schema);

            test('Validates as makeValidator does', () => {
                for (const value of values) {
                    expect(validator.validate(value)).to.deep.equal(runtime.validate(value));
                }
            });

            test('Asserts as makeValidator does', () => {
                for (const value of values) {
                    expect(assertMessage(validator.assert, value)).to.equal(
                        assertMessage(runtime.assert, value)
                    );
                }
            });

            test('Gives the JSON Schema it was generated from', () => {
                expect(
                    validator['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
                ).to.deep.equal(runtime['~standard'].jsonSchema.input({ target: 'draft-2020-12' }));
            });
        });
    }

    test('The module imports only juniper-validator', async () => {
        const js = await readFile(new URL(import.meta.resolve('#generated/validators.js')), 'utf8');
        expect(
            js
                .matchAll(/^import .* from "(?<specifier>[^"]+)";$/gmv)
                .map(match => match.groups!.specifier)
                .toArray()
        ).to.deep.equal(['juniper-validator/standalone']);
    });

    test('This package has no Ajv of its own to resolve', () => {
        expect(() => import.meta.resolve('ajv')).to.throw(/Cannot find package 'ajv'/v);
    });
});
