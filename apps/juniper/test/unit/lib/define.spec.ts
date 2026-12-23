import type { SchemaType } from 'juniper';
import type { AvailableProperties } from '#test/types.js';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    arraySchema,
    components,
    defineRecursive,
    mergeSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    RecursiveSchema,
    stringSchema,
} from 'juniper';
import { suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

suite('define', () => {
    test('Tells an array from an empty object when comparing to the definition', () => {
        const base = stringSchema().metadata('xExtra', []).define('Tagged');

        expect(base.metadata('xExtra', {}).toJSON()).to.deep.equal({
            type: 'string',
            xExtra: {},
        });
    });

    test('Compares schemas derived from a definition the same way when there are many', () => {
        const base = objectSchema({ properties: { city: stringSchema() } }).define('Place');
        const json = objectSchema({
            properties: {
                first: base.description('first'),
                second: base.description('second'),
                changed: base.minProperties(1),
                alsoChanged: base.maxProperties(2),
            },
        }).toJSON();

        expect(json.properties).to.deep.equal({
            first: { description: 'first', $ref: '#/$defs/Place' },
            second: { description: 'second', $ref: '#/$defs/Place' },
            changed: {
                type: 'object',
                properties: { city: { type: 'string' } },
                minProperties: 1,
            },
            alsoChanged: {
                type: 'object',
                properties: { city: { type: 'string' } },
                maxProperties: 2,
            },
        });
    });

    const address = objectSchema({
        properties: { city: stringSchema() },
        required: ['city'],
    }).define('Address');
    const user = objectSchema({
        properties: {
            id: numberSchema({ type: 'integer' }),
            name: stringSchema(),
            home: address,
            work: address,
        },
        required: ['id', 'name'],
        additionalProperties: false,
    }).define('User');

    const addressJson = {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
    };
    const userJson = {
        type: 'object',
        properties: {
            id: { type: 'integer' },
            name: { type: 'string' },
            home: { $ref: '#/$defs/Address' },
            work: { $ref: '#/$defs/Address' },
        },
        required: ['id', 'name'],
        additionalProperties: false,
    };

    test('Emits a $ref, with every definition in $defs', () => {
        expect(user.toJSON()).to.deep.equal({
            $ref: '#/$defs/User',
            $defs: { Address: addressJson, User: userJson },
        });
        expectTypeOf<SchemaType<typeof user>>().toEqualTypeOf<{
            id: number;
            name: string;
            home?: { city: string };
            work?: { city: string };
        }>();
    });

    test('Definitions used inside other schemas are collected', () => {
        const schema = arraySchema(user);
        expect(schema.toJSON({ id: 'users', schema: true })).to.deep.equal({
            type: 'array',
            items: { $ref: '#/$defs/User' },
            $defs: { Address: addressJson, User: userJson },
            $id: 'users',
            $schema: 'https://json-schema.org/draft/2020-12/schema',
        });
        expect(mergeSchema().allOf(address).toJSON()).to.deep.equal({
            allOf: [{ $ref: '#/$defs/Address' }],
            $defs: { Address: addressJson },
        });
    });

    test('Validates with Ajv in strict mode', () => {
        const validate = compile<SchemaType<typeof user>>(arraySchema(user).toJSON());
        expect(validate([{ id: 1, name: 'Ann', home: { city: 'Paris' } }])).to.equal(true);
        expect(validate([{ id: 1, name: 'Ann', home: {} }])).to.equal(false);
        expect(validate([{ id: 1.5, name: 'Ann' }])).to.equal(false);
    });

    test('Characters a URI fragment allows are not percent-encoded', () => {
        const odd = stringSchema().define("$&+,:;=?@!'()*<>");

        expect(objectSchema({ properties: { odd } }).toJSON()).to.deep.equal({
            type: 'object',
            properties: { odd: { $ref: "#/$defs/$&+,:;=?@!'()*%3C%3E" } },
            $defs: { "$&+,:;=?@!'()*<>": { type: 'string' } },
        });
    });

    test('Names are escaped and percent-encoded in the $ref, as a JSON Pointer', () => {
        const odd = stringSchema().define('a/b~c d%é#');
        const recursive = defineRecursive<{ next?: unknown }>('self/ref', self =>
            objectSchema({ properties: { next: self } })
        );
        const json = objectSchema({ properties: { odd, recursive } }).toJSON();

        expect(json).to.deep.equal({
            type: 'object',
            properties: {
                odd: { $ref: '#/$defs/a~1b~0c%20d%25%C3%A9%23' },
                recursive: { $ref: '#/$defs/self~1ref' },
            },
            $defs: {
                'a/b~c d%é#': { type: 'string' },
                'self/ref': {
                    type: 'object',
                    properties: { next: { $ref: '#/$defs/self~1ref' } },
                },
            },
        });
        const validate = compile(json);
        expect(validate({ odd: 'x', recursive: { next: {} } })).to.equal(true);
        expect(validate({ odd: 1 })).to.equal(false);
        expect(validate({ recursive: { next: { next: 1 } } })).to.equal(false);
    });

    suite('Derived schemas', () => {
        test('Annotations keep the reference', () => {
            expect(
                objectSchema({
                    properties: { home: address.description('Home').title('Home address') },
                }).toJSON()
            ).to.deep.equal({
                type: 'object',
                properties: {
                    home: { $ref: '#/$defs/Address', description: 'Home', title: 'Home address' },
                },
                $defs: { Address: addressJson },
            });
        });

        test('Dropping a constraint is emitted inline', () => {
            const patch = address.partial().define('AddressPatch');
            const empty = address.omit(['city']);

            const json = objectSchema({ properties: { patch, empty } }).toJSON();
            expect(json).to.deep.equal({
                type: 'object',
                properties: {
                    patch: { $ref: '#/$defs/AddressPatch' },
                    empty: { type: 'object' },
                },
                $defs: {
                    AddressPatch: { type: 'object', properties: { city: { type: 'string' } } },
                },
            });
            const validate = compile(json);
            expect(validate({ patch: {}, empty: { city: 1 } })).to.equal(true);
            expect(address.partial().toJSON({ openApi30: true })).to.deep.equal({
                type: 'object',
                properties: { city: { type: 'string' } },
            });
        });

        test('Dropping a constraint and made nullable is emitted inline', () => {
            expect(address.partial().nullable().toJSON()).to.deep.equal({
                type: ['object', 'null'],
                properties: { city: { type: 'string' } },
            });
        });

        test('No longer nullable is emitted inline for OpenAPI 3.0', () => {
            const name = stringSchema().nullable().define('Name');

            expect(name.not(nullSchema()).toJSON({ openApi30: true })).to.deep.equal({
                type: 'string',
            });
        });

        test('Clearing an annotation is emitted inline', () => {
            const titled = stringSchema({ title: 'A', default: 'b' }).define('Titled');

            expect(titled.title(null).toJSON()).to.deep.equal({ type: 'string', default: 'b' });
            expect(titled.default().toJSON()).to.deep.equal({ type: 'string', title: 'A' });
        });

        test('Every annotation keeps the reference', () => {
            const home = address
                .default({ city: 'Paris' })
                .deprecated(true)
                .examples([{ city: 'Rome' }])
                .readOnly(true)
                .writeOnly(true);
            const annotations = {
                default: { city: 'Paris' },
                deprecated: true,
                readOnly: true,
                writeOnly: true,
            };
            const schema = objectSchema({ properties: { home } });

            expect(schema.toJSON()).to.deep.equal({
                type: 'object',
                properties: {
                    home: { ...annotations, examples: [{ city: 'Rome' }], $ref: '#/$defs/Address' },
                },
                $defs: { Address: addressJson },
            });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'object',
                properties: {
                    home: {
                        ...annotations,
                        example: { city: 'Rome' },
                        $ref: '#/components/schemas/Address',
                    },
                },
            });
        });

        test('Nullable wraps the reference', () => {
            const schema = objectSchema({ properties: { home: address.nullable() } });
            expect(schema.toJSON()).to.deep.equal({
                type: 'object',
                properties: { home: { anyOf: [{ $ref: '#/$defs/Address' }, { type: 'null' }] } },
                $defs: { Address: addressJson },
            });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'object',
                properties: {
                    home: {
                        anyOf: [{ $ref: '#/components/schemas/Address' }, { enum: [null] }],
                    },
                },
            });

            const validate = compile(schema.toJSON());
            expect(validate({ home: null })).to.equal(true);
            expect(validate({ home: { city: 'Paris' } })).to.equal(true);
            expect(validate({ home: {} })).to.equal(false);
        });

        test('Nullable reference in OpenAPI 3.0 allows null where nullable has a type', () => {
            const schema = objectSchema({ properties: { home: address.nullable() } });
            // Not strict, for `components`. Ajv reads `nullable` as OpenAPI 3.0.3 does, and refuses it without `type`.
            const validate = compile(
                {
                    ...schema.toJSON({ openApi30: true }),
                    components: { schemas: components([schema], { openApi30: true }) },
                },
                { strict: false }
            );
            expect(validate({ home: null })).to.equal(true);
            expect(validate({ home: { city: 'Paris' } })).to.equal(true);
            expect(validate({ home: {} })).to.equal(false);
        });

        test('Other changes are emitted inline, without the unused definition', () => {
            expect(user.omit(['id', 'home', 'work']).toJSON()).to.deep.equal({
                type: 'object',
                properties: { name: { type: 'string' } },
                required: ['name'],
                additionalProperties: false,
            });
            expect(user.nullable().minProperties(1).toJSON()).to.deep.equal({
                ...userJson,
                type: ['object', 'null'],
                minProperties: 1,
                $defs: { Address: addressJson },
            });
        });
    });

    suite('Each definition is serialized once', () => {
        test('Deeply shared definitions serialize quickly', () => {
            // Serializing every path separately takes 4^11 steps, seconds rather than milliseconds
            // Typed as the leaf: each level's type nests the one below, which the loop can't express
            let schema = stringSchema().define('Level0');
            for (let i = 1; i <= 11; ++i) {
                schema = objectSchema({ properties: { a: schema, b: schema } }).define(
                    `Level${i}`
                ) as unknown as typeof schema;
            }

            const $defs = schema.toJSON().$defs as Record<string, unknown>;
            expect(Object.keys($defs)).to.have.length(12);
            expect($defs.Level11).to.deep.equal({
                type: 'object',
                properties: { a: { $ref: '#/$defs/Level10' }, b: { $ref: '#/$defs/Level10' } },
            });
        });

        test('A changed definition in different combinations is serialized for each', () => {
            // Nullable only where the combination allows `null`
            const positive = numberSchema().define('Count').nullable().minimum(1);

            expect(
                objectSchema({
                    properties: {
                        a: numberSchema().allOf(positive),
                        b: mergeSchema().allOf(positive),
                    },
                }).toJSON()
            ).to.deep.equal({
                type: 'object',
                properties: {
                    a: { type: 'number', allOf: [{ type: 'number', minimum: 1 }] },
                    b: { allOf: [{ type: ['number', 'null'], minimum: 1 }] },
                },
            });
        });

        test('A changed definition reused from a comparison still collects what it uses', () => {
            // Uses `Address` once: a second use would register it again from the cache
            const owner = objectSchema({ properties: { home: address } }).define('Owner');
            const derived = owner.minProperties(1);
            const wrapper = objectSchema({
                properties: { name: stringSchema(), owner: derived },
            }).define('Wrapper');

            // `derived` is first serialized only to compare with `Wrapper`'s definition
            expect(
                objectSchema({
                    properties: { wrapper: wrapper.omit(['owner']), owner: derived },
                }).toJSON()
            ).to.deep.equal({
                type: 'object',
                properties: {
                    wrapper: { type: 'object', properties: { name: { type: 'string' } } },
                    owner: {
                        type: 'object',
                        properties: { home: { $ref: '#/$defs/Address' } },
                        minProperties: 1,
                    },
                },
                $defs: { Address: addressJson },
            });
        });

        test('A definition reused from a comparison is still collected', () => {
            const team = objectSchema({
                properties: { name: stringSchema(), lead: user },
                required: ['name'],
            }).define('Team');

            // `team` is inlined, so `user` is first serialized only to compare with `Team`'s definition
            expect(
                objectSchema({ properties: { team: team.omit(['lead']), user } }).toJSON()
            ).to.deep.equal({
                type: 'object',
                properties: {
                    team: {
                        type: 'object',
                        properties: { name: { type: 'string' } },
                        required: ['name'],
                    },
                    user: { $ref: '#/$defs/User' },
                },
                $defs: { Address: addressJson, User: userJson },
            });
        });
    });

    test('A name OpenAPI 3.0 does not allow fails for it alone', () => {
        const schema = objectSchema({ properties: { a: stringSchema().define('A b') } });

        expect(() => schema.toJSON({ openApi30: true })).to.throw(
            'The definition name "A b" is not allowed by OpenAPI 3.0'
        );
        expect(schema.toJSON()).to.have.nested.property('properties.a.$ref', '#/$defs/A%20b');
        expect(stringSchema().define('a-Z_0.9').toJSON({ openApi30: true })).to.deep.equal({
            $ref: '#/components/schemas/a-Z_0.9',
        });
    });

    test('Different schemas with the same name fail', () => {
        const other = objectSchema().define('User');
        expect(() => objectSchema({ properties: { a: user, b: other } }).toJSON()).to.throw(
            'Different schemas are defined with the same name: "User"'
        );
        // The same schema can be used any number of times
        expect(() => objectSchema({ properties: { a: user, b: user } }).toJSON()).not.to.throw();
    });

    test('Defining a referenced schema references the reference', () => {
        expect(stringSchema().ref('#/external').define('External').toJSON()).to.deep.equal({
            $ref: '#/$defs/External',
            $defs: { External: { $ref: '#/external' } },
        });
    });

    suite('OpenAPI', () => {
        test('OpenAPI 3.0 references components, without $defs', () => {
            expect(user.toJSON({ openApi30: true })).to.deep.equal({
                $ref: '#/components/schemas/User',
            });
        });

        test('components() collects every definition', () => {
            const post = objectSchema({
                properties: { author: user, title: stringSchema() },
            });
            expect(components([post, address], { openApi30: true })).to.deep.equal({
                User: {
                    ...userJson,
                    properties: {
                        ...userJson.properties,
                        home: { $ref: '#/components/schemas/Address' },
                        work: { $ref: '#/components/schemas/Address' },
                    },
                },
                Address: addressJson,
            });
        });

        test('components() serializes for draft 2020-12 by default', () => {
            expect(components([numberSchema().nullable().define('Count')])).to.deep.equal({
                Count: { type: ['number', 'null'] },
            });
        });

        test('Other paths are left to the caller', () => {
            const definitionsPath = '#/components/schemas/';
            expect(user.toJSON({ definitionsPath })).to.deep.equal({
                $ref: '#/components/schemas/User',
            });
            expect(Object.keys(components([user]))).to.deep.equal(['Address', 'User']);
            expect(components([address], { definitionsPath: '#/definitions/' })).to.deep.equal({
                Address: addressJson,
            });
        });
    });

    suite('Deterministic output', () => {
        const build = (order: 'address-first' | 'user-first'): string => {
            const tag = stringSchema().define('Tag');
            const post = objectSchema({ properties: { tag } }).define('Post');
            const schema = objectSchema({
                properties:
                    order === 'address-first' ? { address, post, user } : { user, post, address },
            });
            return JSON.stringify([
                Object.keys(schema.toJSON().$defs!),
                Object.keys(components([schema])),
            ]);
        };

        test('Same schema, same JSON', () => {
            expect(JSON.stringify(user.toJSON())).to.equal(JSON.stringify(user.toJSON()));
            expect(build('address-first')).to.equal(build('address-first'));
        });

        test('Definitions are sorted by name, not by use', () => {
            expect(build('user-first')).to.equal(build('address-first'));
            expect(JSON.parse(build('user-first'))).to.deep.equal([
                ['Address', 'Post', 'Tag', 'User'],
                ['Address', 'Post', 'Tag', 'User'],
            ]);
        });
    });

    test('Nested .ref() schemas serialize', () => {
        expect(
            objectSchema({ properties: { id: stringSchema().ref('#/external') } }).toJSON()
        ).to.deep.equal({
            type: 'object',
            properties: { id: { $ref: '#/external' } },
        });
    });

    suite('defineRecursive', () => {
        interface TreeNode {
            value: number;
            children: TreeNode[];
            parent?: TreeNode | null;
        }
        const tree = defineRecursive<TreeNode>('TreeNode', self =>
            objectSchema({
                properties: {
                    value: numberSchema(),
                    children: arraySchema(self),
                    parent: self.nullable().description('Parent'),
                },
                required: ['value', 'children'],
                additionalProperties: false,
            })
        );
        const treeJson = {
            type: 'object',
            properties: {
                value: { type: 'number' },
                children: { type: 'array', items: { $ref: '#/$defs/TreeNode' } },
                parent: {
                    description: 'Parent',
                    anyOf: [{ $ref: '#/$defs/TreeNode' }, { type: 'null' }],
                },
            },
            required: ['value', 'children'],
            additionalProperties: false,
        };

        test('References itself', () => {
            expect(tree.toJSON()).to.deep.equal({
                $ref: '#/$defs/TreeNode',
                $defs: { TreeNode: treeJson },
            });
            expectTypeOf<SchemaType<typeof tree>>().toEqualTypeOf<TreeNode>();
        });

        test('Validates nested values', () => {
            const validate = compile(tree.toJSON());
            expect(
                validate({
                    value: 1,
                    children: [{ value: 2, children: [], parent: null }],
                })
            ).to.equal(true);
            expect(validate({ value: 1, children: [{ value: 2 }] })).to.equal(false);
        });

        test('Usable like any definition', () => {
            const forest = objectSchema({ properties: { trees: arraySchema(tree.nullable()) } });
            expect(forest.toJSON({ openApi30: true })).to.deep.equal({
                type: 'object',
                properties: {
                    trees: {
                        type: 'array',
                        items: {
                            anyOf: [{ $ref: '#/components/schemas/TreeNode' }, { enum: [null] }],
                        },
                    },
                },
            });
            expect(components([forest], { openApi30: true })).to.have.deep.nested.property(
                'TreeNode.properties.parent',
                {
                    description: 'Parent',
                    anyOf: [{ $ref: '#/components/schemas/TreeNode' }, { enum: [null] }],
                }
            );
            expect(() =>
                objectSchema({
                    properties: { a: tree, b: objectSchema().define('TreeNode') },
                }).toJSON()
            ).to.throw('Different schemas are defined with the same name: "TreeNode"');
        });

        test('A composition with a recursive definition is nullable when the definition is', () => {
            const link = defineRecursive<Record<string, unknown>>('Link', self =>
                objectSchema({ properties: { next: self } })
            );
            const chain = defineRecursive<Record<string, unknown> | null>('Chain', self =>
                objectSchema({ properties: { next: self } }).nullable()
            );
            const schema = objectSchema().nullable().allOf(chain);
            const json = schema.toJSON();

            expect(json).to.deep.include({
                type: ['object', 'null'],
                allOf: [{ $ref: '#/$defs/Chain' }],
            });
            expect(compile(json)(null)).to.equal(true);
            expect(objectSchema().nullable().allOf(link).toJSON().type).to.equal('object');
            expect(objectSchema().allOf(chain).toJSON().type).to.equal('object');
        });

        test('A recursive definition that is one of its own branches', () => {
            const loop = defineRecursive<Record<string, unknown> | null>('Loop', self =>
                mergeSchema().allOf(mergeSchema().anyOf([objectSchema(), self]))
            );

            // Unknown, so `null` stays allowed by the `type`, and the definition decides
            expect(objectSchema().nullable().allOf(loop).toJSON()).to.deep.include({
                type: ['object', 'null'],
                allOf: [{ $ref: '#/$defs/Loop' }],
            });
        });

        test('Mutually recursive definitions', () => {
            interface Folder {
                files: File[];
            }
            interface File {
                folder: Folder;
            }
            const folder = defineRecursive<Folder>('Folder', self =>
                objectSchema({
                    properties: {
                        files: arraySchema(
                            defineRecursive<File>('File', () =>
                                objectSchema({ properties: { folder: self }, required: ['folder'] })
                            )
                        ),
                    },
                    required: ['files'],
                })
            );
            expect(folder.toJSON()).to.deep.equal({
                $ref: '#/$defs/Folder',
                $defs: {
                    Folder: {
                        type: 'object',
                        properties: { files: { type: 'array', items: { $ref: '#/$defs/File' } } },
                        required: ['files'],
                    },
                    File: {
                        type: 'object',
                        properties: { folder: { $ref: '#/$defs/Folder' } },
                        required: ['folder'],
                    },
                },
            });
        });

        test('The built schema must produce the declared type', () => {
            defineRecursive<TreeNode>('TreeNode', self =>
                // @ts-expect-error
                objectSchema({ properties: { value: stringSchema(), children: arraySchema(self) } })
            );
        });

        test('Only annotations and nullable apply to the reference', () => {
            defineRecursive<TreeNode>('TreeNode', self => {
                expect(self).to.be.an.instanceOf(RecursiveSchema);
                expectTypeOf<AvailableProperties<typeof self>>().toEqualTypeOf<
                    | 'cast'
                    | 'default'
                    | 'deprecated'
                    | 'description'
                    | 'example'
                    | 'examples'
                    | 'nullable'
                    | 'readOnly'
                    | 'title'
                    | 'toJSON'
                    | 'writeOnly'
                    | '~standard'
                >();
                return tree;
            });
        });
    });
});
