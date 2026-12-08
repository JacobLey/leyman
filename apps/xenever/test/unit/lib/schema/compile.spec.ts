import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, x, XeneverInvalidSchemaError, XeneverValidationError } from 'xenever';

/**
 * Asserts a root declaration is an invalid schema value.
 *
 * @param declaration - the root declaration
 * @param reason - matches the message
 * @param path - path to the invalid construct
 */
const expectInvalidSchema = (declaration: unknown, reason: RegExp, path: string): void => {
    expect(() => parse('<a/>', declaration as x.Element))
        .to.throw(XeneverInvalidSchemaError, reason)
        .that.includes({ path });
};

/**
 * A root `a` with a complex type.
 *
 * @param type - the complex type's properties
 * @returns the declaration
 */
const root = (type: Record<string, unknown>): unknown => ({
    kind: 'element',
    name: 'a',
    type: { kind: 'complex', ...type },
});

/**
 * A root `a` with a content model.
 *
 * @param content - the content model
 * @returns the declaration
 */
const withContent = (content: unknown): unknown => root({ content });

suite('Schema checks', () => {
    suite('Elements', () => {
        test('Rejects an invalid declaration each time it is compiled', () => {
            const invalid = withContent({ kind: 'sequence', particles: [{ kind: 'nope' }] });
            const wrapped = withContent({ kind: 'sequence', particles: [invalid] });
            for (const declaration of [invalid, wrapped, invalid]) {
                expect(() => parse('<a/>', declaration as x.Element)).to.throw(
                    XeneverInvalidSchemaError
                );
            }
        });

        test('Rejects what is not an object', () => {
            expectInvalidSchema(null, /Expected an object \(at \/\)/v, '/');
            expectInvalidSchema([], /Expected an object/v, '/');
        });

        test('Rejects another kind as the root', () => {
            expectInvalidSchema(
                x.attribute('a', x.int()),
                /Unknown property `type`|Expected an element declaration/v,
                '/'
            );
            expectInvalidSchema(
                { kind: 'attribute', name: 'a', type: { kind: 'int' } },
                /Expected an element declaration, not "attribute"/v,
                '/'
            );
        });

        test('Rejects an unknown property', () => {
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: { kind: 'int' }, minOccur: 0 },
                /Unknown property `minOccur`/v,
                '/'
            );
        });

        test('Rejects a name that is not an NCName', () => {
            expectInvalidSchema(x.element('a:b', x.int()), /Name "a:b" is not an NCName/v, '/name');
            expectInvalidSchema(
                { kind: 'element', name: 1, type: { kind: 'int' } },
                /Name 1 is not an NCName/v,
                '/name'
            );
        });

        test('Rejects an empty namespace', () => {
            expectInvalidSchema(
                x.element('a', x.int(), { namespace: '' }),
                /must not be empty; leave it out/v,
                '/namespace'
            );
            expectInvalidSchema(
                x.element('a', x.int(), { namespace: 1 as unknown as string }),
                /Expected a string/v,
                '/namespace'
            );
        });

        test('Rejects an empty key or one starting with #', () => {
            expectInvalidSchema(
                x.element('a', x.int(), { key: '' }),
                /A key must not be empty or start with `#`/v,
                '/key'
            );
            expectInvalidSchema(x.element('a', x.int(), { key: '#a' }), /start with `#`/v, '/key');
        });

        test('Rejects invalid occurrences', () => {
            expectInvalidSchema(
                x.element('a', x.int(), { minOccurs: -1 }),
                /at least 0/v,
                '/minOccurs'
            );
            expectInvalidSchema(
                x.element('a', x.int(), { maxOccurs: 0 }),
                /at least 1/v,
                '/maxOccurs'
            );
            expectInvalidSchema(
                x.element('a', x.int(), { maxOccurs: 'many' as never }),
                /at least 1/v,
                '/maxOccurs'
            );
            expectInvalidSchema(
                x.element('a', x.int(), { minOccurs: 3, maxOccurs: 2 }),
                /`maxOccurs` is less than `minOccurs`/v,
                '/maxOccurs'
            );
        });

        test('Rejects a declaration without a name, a type or a string value constraint', () => {
            expectInvalidSchema(
                { kind: 'element', type: { kind: 'int' } },
                /^Name undefined is not an NCName/v,
                '/name'
            );
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: 'int' },
                /^Expected an object/v,
                '/type'
            );
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: null },
                /^Expected an object/v,
                '/type'
            );
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: { kind: 'int' }, fixed: 1 },
                /^Expected a string/v,
                '/fixed'
            );
        });

        test('Accepts an attribute whose use is optional', () => {
            const declaration = root({
                attributes: [x.attribute('b', x.int(), { use: 'optional' })],
            });
            expect(parse('<a/>', declaration as x.Element)).to.deep.equal({ attributes: {} });
        });

        test('Rejects what is not an object among particles and attributes', () => {
            expectInvalidSchema(
                withContent({ kind: 'sequence', particles: [null] }),
                /^Expected an object/v,
                '/type/content/particles/0'
            );
            expectInvalidSchema(
                withContent({ kind: 'all', particles: [null] }),
                /^An `all` group holds only elements and wildcards/v,
                '/type/content/particles/0'
            );
            expectInvalidSchema(
                root({ attributes: [null] }),
                /^Expected an object/v,
                '/type/attributes/0'
            );
        });

        test('Locates invalid ordered and text properties', () => {
            expectInvalidSchema(
                root({ content: x.sequence([]), ordered: 1 }),
                /^Expected a boolean/v,
                '/type/ordered'
            );
            expectInvalidSchema(
                root({ text: { kind: 'nope' } }),
                /Unknown simple type kind/v,
                '/type/text'
            );
        });

        test('Rejects an element declared twice differently, however deep the difference', () => {
            const inner = (maxOccurs: number): x.ComplexType =>
                x.complex({
                    content: x.sequence([x.element('b', x.int(), { minOccurs: 0, maxOccurs })]),
                });
            for (const [first, second] of [
                [
                    x.element('a', x.int({ maxInclusive: 1 })),
                    x.element('a', x.int({ maxInclusive: 2 })),
                ],
                [x.element('a', inner(1)), x.element('a', inner(2))],
            ] as const) {
                expectInvalidSchema(
                    withContent(x.sequence([first, second])),
                    /^Element `a` is declared twice in one content model, with different types/v,
                    '/type/content/particles/1'
                );
            }
            expectInvalidSchema(
                withContent(
                    x.sequence([
                        x.element('a', x.int()),
                        x.element('a', x.int(), { nillable: true }),
                    ])
                ),
                /^Element `a` is declared twice in one content model with the same type but otherwise differently/v,
                '/type/content/particles/1'
            );
        });

        test('Rejects an unknown type', () => {
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: { kind: 'text' } },
                /Unknown simple type kind "text"/v,
                '/type'
            );
        });

        test('Rejects an invalid list item', () => {
            expectInvalidSchema(
                x.element('a', x.list(x.list(x.int()) as never)),
                /must not be or contain a list/v,
                '/type/item'
            );
            expectInvalidSchema(
                x.element('a', x.list(x.union([x.list(x.int())]))),
                /must not be or contain a list/v,
                '/type/item'
            );
            expectInvalidSchema(
                x.element('a', x.list(x.union([x.int(), x.list(x.int())]))),
                /must not be or contain a list/v,
                '/type/item'
            );
        });

        test('Rejects a union without members', () => {
            expectInvalidSchema(
                x.element('a', x.union([])),
                /at least one member/v,
                '/type/members'
            );
            expectInvalidSchema(
                x.element('a', x.union([{ kind: 'nope' } as never])),
                /Unknown simple type kind/v,
                '/type/members/0'
            );
        });

        test('Rejects abstract that is not a boolean', () => {
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: { kind: 'string' }, abstract: 'yes' },
                /Expected a boolean/v,
                '/abstract'
            );
        });
    });

    suite('Types an xsi:type may select', () => {
        const named = { kind: 'complex', name: 'Base' };

        /**
         * A root `a` of a type named `Base`, with `types`.
         *
         * @param types - the `types` property
         * @param type - its type
         * @returns the declaration
         */
        const withTypes = (types: unknown, type: unknown = named): unknown => ({
            kind: 'element',
            name: 'a',
            type,
            types,
        });

        test('Rejects types that are not a getter of an array', () => {
            expectInvalidSchema(withTypes([]), /Expected `types` to be a function/v, '/types');
            expectInvalidSchema(
                withTypes(() => 'no'),
                /Expected an array/v,
                '/types()'
            );
        });

        test('Rejects types on an element whose complex type has no name', () => {
            expectInvalidSchema(
                withTypes(() => [], { kind: 'complex' }),
                /`types` needs the element to have a simple type, or a complex type with a `name`/v,
                '/types'
            );
        });

        test('Rejects a listed type that is not a complex type, or is invalid', () => {
            expectInvalidSchema(
                withTypes(() => [{ kind: 'string' }]),
                /Expected a complex type/v,
                '/types()/0'
            );
            expectInvalidSchema(
                withTypes(() => [null]),
                /Expected a complex type/v,
                '/types()/0'
            );
            expectInvalidSchema(
                withTypes(() => [{ kind: 'complex', name: 'D', other: 1 }]),
                /other/v,
                '/types()/0'
            );
        });

        test('Rejects a listed type without a name, or abstract', () => {
            expectInvalidSchema(
                withTypes(() => [{ kind: 'complex' }]),
                /A type `xsi:type` may select needs a `name`/v,
                '/types()/0'
            );
            expectInvalidSchema(
                withTypes(() => [{ kind: 'complex', name: 'D', abstract: true }]),
                /An abstract type can not be selected by `xsi:type`/v,
                '/types()/0'
            );
        });

        test('Rejects a type listed twice, or that is the type of the element', () => {
            expectInvalidSchema(
                withTypes(() => [
                    { kind: 'complex', name: 'D' },
                    { kind: 'complex', name: 'D' },
                ]),
                /Type `D` is listed twice, or is the type of the element/v,
                '/types()/1'
            );
            expectInvalidSchema(
                withTypes(() => [named]),
                /Type `Base` is listed twice, or is the type of the element/v,
                '/types()/0'
            );
        });

        test('Rejects a key used by two types', () => {
            expectInvalidSchema(
                withTypes(() => [{ kind: 'complex', name: 'Base', namespace: 'urn:b' }]),
                /Type key `Base` is used by two types of one element; set `key` on one/v,
                '/types()/0'
            );
            expect(() =>
                parse(
                    '<a/>',
                    withTypes(() => [
                        { kind: 'complex', name: 'Base', namespace: 'urn:b', key: 'Other' },
                    ]) as x.Element
                )
            ).not.to.throw();
        });

        suite('On an element of a simple type', () => {
            const simple = { kind: 'int', name: 'Base' };

            test('Rejects a listed type that is a complex type without text, or has no name', () => {
                expectInvalidSchema(
                    withTypes(() => [{ kind: 'complex', name: 'D' }], simple),
                    /Expected a simple type, or a complex type with `text`/v,
                    '/types()/0'
                );
                expect(() =>
                    parse(
                        '<a>1</a>',
                        withTypes(
                            () => [{ kind: 'complex', name: 'D', text: { kind: 'int' } }],
                            simple
                        ) as x.Element
                    )
                ).not.to.throw();
                expectInvalidSchema(
                    withTypes(() => [{ kind: 'int', facets: { minInclusive: 1 } }], simple),
                    /A type `xsi:type` may select needs a `name`/v,
                    '/types()/0'
                );
            });

            test('Rejects a type listed twice, or that is the type of the element', () => {
                expectInvalidSchema(
                    withTypes(() => [simple], simple),
                    /Type `Base` is listed twice, or is the type of the element/v,
                    '/types()/0'
                );
                expectInvalidSchema(
                    withTypes(() => [{ kind: 'short' }, { kind: 'short' }], { kind: 'int' }),
                    /Type `short` in `[^`]+` is listed twice/v,
                    '/types()/1'
                );
            });

            test('Rejects a name on a type with a namespace and no name, or an invalid one', () => {
                expectInvalidSchema(
                    { kind: 'element', name: 'a', type: { kind: 'int', namespace: 'urn:a' } },
                    /A type with a `namespace` needs a `name`/v,
                    '/type/namespace'
                );
                expectInvalidSchema(
                    { kind: 'element', name: 'a', type: { kind: 'int', name: 'a:b' } },
                    /is not an NCName/v,
                    '/type/name'
                );
                expectInvalidSchema(
                    { kind: 'element', name: 'a', type: { kind: 'int', name: 'b', namespace: '' } },
                    /A namespace name must not be empty/v,
                    '/type/namespace'
                );
            });

            test('Rejects blockBuiltins on an element of a complex type', () => {
                expectInvalidSchema(
                    { kind: 'element', name: 'a', type: named, blockBuiltins: true },
                    /`blockBuiltins` needs the element to have a simple type/v,
                    '/blockBuiltins'
                );
            });
        });

        suite('On an element with a default or fixed value', () => {
            const textual = { kind: 'complex', name: 'Base', text: { kind: 'string' } };

            test('Accepts a listed type without text, which decides whether it can be empty', () => {
                for (const constraint of ['default', 'fixed']) {
                    expect(() =>
                        parse('<a>a</a>', {
                            ...(withTypes(
                                () => [{ kind: 'complex', name: 'D' }],
                                textual
                            ) as object),
                            [constraint]: 'a',
                        } as unknown as x.Element)
                    ).not.to.throw();
                }
            });

            test('Reads the value as a listed type with QName text, against its namespaces', () => {
                const declaration = {
                    ...(withTypes(
                        () => [{ kind: 'complex', name: 'D', text: { kind: 'QName' } }],
                        textual
                    ) as object),
                    fixed: 'p:v',
                    namespaces: { p: 'urn:p' },
                } as unknown as x.Element;
                const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="D"';
                expect(parse(`<a ${xsi} xmlns:q="urn:p">q:v</a>`, declaration)).to.deep.equal({
                    type: 'D',
                    attributes: {},
                    text: { namespace: 'urn:p', localName: 'v' },
                });
                expect(() => parse(`<a ${xsi} xmlns:p="urn:other">p:v</a>`, declaration))
                    .to.throw(XeneverValidationError, /^Element `a` must be "p:v"/v)
                    .that.includes({ path: '/a' });
            });
        });

        test('Rejects a type name that is not an NCName, or a key that is empty', () => {
            expectInvalidSchema(
                root({ name: 'a:b' }),
                /Name "a:b" is not an NCName/v,
                '/type/name'
            );
            expectInvalidSchema(
                root({ name: 'T', key: '' }),
                /A key must not be empty/v,
                '/type/key'
            );
            expectInvalidSchema(
                root({ name: 'T', namespace: '' }),
                /A namespace name must not be empty/v,
                '/type/namespace'
            );
        });

        test('Rejects a namespace or key on a type without a name', () => {
            expectInvalidSchema(
                root({ namespace: 'urn:a' }),
                /`namespace` needs a `name`/v,
                '/type/namespace'
            );
            expectInvalidSchema(root({ key: 'K' }), /`key` needs a `name`/v, '/type/key');
        });

        test('Rejects abstract that is not a boolean', () => {
            expectInvalidSchema(root({ abstract: 1 }), /Expected a boolean/v, '/type/abstract');
        });
    });

    suite('Complex types', () => {
        test('Rejects an unknown property', () => {
            expectInvalidSchema(root({ mixd: true }), /Unknown property `mixd`/v, '/type');
        });

        test('Rejects both content and text', () => {
            expectInvalidSchema(
                root({ content: x.sequence([]), text: x.string() }),
                /either `content` or `text`/v,
                '/type'
            );
        });

        test('Rejects attributes that are not an array', () => {
            expectInvalidSchema(root({ attributes: {} }), /Expected an array/v, '/type/attributes');
        });

        test('Rejects an invalid attribute', () => {
            expectInvalidSchema(
                root({ attributes: [x.element('b', x.int())] }),
                /Expected an attribute declaration|Unknown property/v,
                '/type/attributes/0'
            );
            expectInvalidSchema(
                root({ attributes: [{ kind: 'element', name: 'b', type: { kind: 'int' } }] }),
                /Expected an attribute declaration, not "element"/v,
                '/type/attributes/0'
            );
            expectInvalidSchema(
                root({ attributes: [x.attribute('b', x.int(), { use: 'prohibited' as never })] }),
                /`use` must be `optional` or `required`/v,
                '/type/attributes/0/use'
            );
            expectInvalidSchema(
                root({ attributes: [x.attribute('b', x.complex() as never)] }),
                /Unknown simple type kind "complex"/v,
                '/type/attributes/0/type'
            );
        });

        test('Rejects an attribute declared twice', () => {
            expectInvalidSchema(
                root({ attributes: [x.attribute('b', x.int()), x.attribute('b', x.token())] }),
                /Attribute `b` is declared twice/v,
                '/type/attributes/1'
            );
        });

        test('Rejects an attribute key used twice', () => {
            expectInvalidSchema(
                root({
                    attributes: [
                        x.attribute('b', x.int()),
                        x.attribute('c', x.int(), { key: 'b' }),
                    ],
                }),
                /Attribute key `b` is used twice/v,
                '/type/attributes/1'
            );
        });
    });

    suite('Content models', () => {
        test('Rejects content that is not a model group', () => {
            expectInvalidSchema(
                withContent(x.element('b', x.int())),
                /Expected a model group|Unknown property/v,
                '/type/content'
            );
            expectInvalidSchema(
                withContent({ kind: 'element', particles: [] }),
                /Expected a model group, not "element"/v,
                '/type/content'
            );
        });

        test('Rejects particles that are not an array', () => {
            expectInvalidSchema(
                withContent({ kind: 'sequence', particles: {} }),
                /Expected an array/v,
                '/type/content/particles'
            );
        });

        test('Rejects an invalid particle', () => {
            expectInvalidSchema(
                withContent(x.sequence([{ kind: 'nope' } as never])),
                /Expected an element declaration|Unknown property/v,
                '/type/content/particles/0'
            );
            expectInvalidSchema(
                withContent(
                    x.sequence([
                        { kind: 'element', name: 'b', type: { kind: 'int' }, maxOccurs: 0 },
                    ] as never)
                ),
                /at least 1/v,
                '/type/content/particles/0/maxOccurs'
            );
        });

        test('Rejects a lazy reference without a getter', () => {
            expectInvalidSchema(
                withContent(x.sequence([{ kind: 'lazy', get: 1 } as never])),
                /Expected `get` to be a function/v,
                '/type/content/particles/0/get'
            );
        });

        test('Rejects an invalid declaration behind a lazy reference', () => {
            expectInvalidSchema(
                withContent(x.sequence([x.lazy(() => x.element('1', x.int()))])),
                /Name "1" is not an NCName/v,
                '/type/content/particles/0/get()/name'
            );
        });

        test('Rejects an all group occurring more than once', () => {
            expectInvalidSchema(
                withContent(x.all([], { maxOccurs: 2 })),
                /occurs at most once/v,
                '/type/content/maxOccurs'
            );
        });

        test('Rejects a group in an all group', () => {
            expectInvalidSchema(
                withContent(x.all([x.sequence([])])),
                /holds only elements/v,
                '/type/content/particles/0'
            );
        });

        test('Rejects an element declared twice with different types', () => {
            expectInvalidSchema(
                withContent(x.sequence([x.element('b', x.int()), x.element('b', x.token())])),
                /Element `b` is declared twice in one content model, with different types/v,
                '/type/content/particles/1'
            );
        });

        test('Rejects an element declared twice with one type but different value constraints', () => {
            expectInvalidSchema(
                withContent(
                    x.sequence([
                        x.element('b', x.int(), { default: '1' }),
                        x.element('b', x.int(), { default: '2' }),
                    ])
                ),
                /Element `b` is declared twice in one content model with the same type but otherwise differently/v,
                '/type/content/particles/1'
            );
        });

        test('Accepts an element declared twice the same way, occurrences aside', () => {
            const a = x.element(
                'a',
                x.complex({
                    content: x.sequence([
                        x.element('b', x.int({ enumeration: [1] })),
                        x.element('b', x.int({ enumeration: [1] }), { minOccurs: 0 }),
                    ]),
                })
            );
            expect(parse('<a><b>1</b></a>', a).children).to.deep.equal({ b: [1] });
        });

        test('Accepts an element declared twice with properties in another order', () => {
            const a = x.element(
                'a',
                x.complex({
                    content: x.sequence([
                        { kind: 'element', name: 'b', type: x.int(), default: '1' },
                        { default: '1', type: x.int(), name: 'b', kind: 'element' },
                    ] as x.Element[]),
                })
            );
            expect(parse('<a><b/><b>2</b></a>', a).children).to.deep.equal({ b: [1, 2] });
        });

        test('Rejects a key used by two elements', () => {
            expectInvalidSchema(
                withContent(
                    x.sequence([
                        x.element('b', x.int()),
                        x.element('b', x.int(), { namespace: 'urn:b' }),
                    ])
                ),
                /Key `b` is used by two elements in one content model; set `key` on one/v,
                '/type/content/particles/1'
            );
        });
    });

    suite('Ordered and mixed content', () => {
        test('Rejects ordered or mixed without content', () => {
            expectInvalidSchema(
                root({ ordered: true }),
                /`ordered` needs `content`/v,
                '/type/ordered'
            );
            expectInvalidSchema(
                root({ mixed: true, text: { kind: 'string' } }),
                /`mixed` needs `content`; for text only, use `text`/v,
                '/type/mixed'
            );
        });

        test('Rejects mixed content that is not ordered', () => {
            expectInvalidSchema(
                root({ mixed: true, ordered: false, content: x.sequence([]) }),
                /Mixed content is always ordered/v,
                '/type/ordered'
            );
        });

        test('Rejects a flag that is not a boolean', () => {
            expectInvalidSchema(
                root({ mixed: 'yes', content: x.sequence([]) }),
                /Expected a boolean/v,
                '/type/mixed'
            );
        });
    });

    suite('Wildcards', () => {
        test('Rejects types an xsi:type may not select', () => {
            expectInvalidSchema(
                withContent(x.sequence([x.any({ types: [] as never })])),
                /Expected `types` to be a function/v,
                '/type/content/particles/0/types'
            );
            for (const type of [x.complex(), x.complex({ name: 'A', abstract: true })]) {
                expectInvalidSchema(
                    withContent(x.sequence([x.any({ types: () => [type] })])),
                    /needs a `name`|abstract/v,
                    '/type/content/particles/0/types()/0'
                );
            }
        });

        test('Accepts a type that holds the wildcard listing it', () => {
            const looped: x.ComplexType = x.complex({
                name: 'Looped',
                content: x.sequence([x.any({ types: () => [looped], minOccurs: 0 })]),
            });
            expect(
                parse(
                    '<a xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><b xsi:type="Looped"><c xsi:type="Looped"/></b></a>',
                    x.element('a', looped)
                )
            ).to.have.nested.property('children.#any[0].localName', 'b');
        });

        test('Rejects both namespace and notNamespace', () => {
            expectInvalidSchema(
                withContent(x.sequence([x.any({ namespace: ['urn:a'], notNamespace: [null] })])),
                /either `namespace` or `notNamespace`/v,
                '/type/content/particles/0'
            );
        });

        test('Accepts an empty namespace list, which allows nothing', () => {
            expect(() =>
                parse(
                    '<a/>',
                    root({
                        attributes: [x.anyAttribute({ namespace: [] })],
                        content: x.sequence([x.any({ namespace: [], minOccurs: 0 })]),
                    }) as x.Element
                )
            ).not.to.throw();
        });

        test('Rejects a namespace that is not a name or null', () => {
            expectInvalidSchema(
                withContent(x.sequence([x.any({ notNamespace: ['urn:a', ''] })])),
                /Expected a namespace name, or `null` for no namespace/v,
                '/type/content/particles/0/notNamespace/1'
            );
            expectInvalidSchema(
                withContent({ kind: 'sequence', particles: [{ kind: 'any', namespace: [1] }] }),
                /Expected a namespace name/v,
                '/type/content/particles/0/namespace/0'
            );
        });

        test('Rejects two attribute wildcards', () => {
            expectInvalidSchema(
                root({ attributes: [x.anyAttribute(), x.anyAttribute()] }),
                /at most one attribute wildcard/v,
                '/type/attributes/1'
            );
        });

        test('Rejects an unknown processContents', () => {
            expectInvalidSchema(
                withContent({
                    kind: 'sequence',
                    particles: [{ kind: 'any', processContents: 'none' }],
                }),
                /`processContents` must be `skip`, `lax` or `strict`/v,
                '/type/content/particles/0/processContents'
            );
        });

        test('Rejects declarations that are not a getter of an array', () => {
            expectInvalidSchema(
                root({ attributes: [{ kind: 'anyAttribute', declarations: [] }] }),
                /Expected `declarations` to be a function/v,
                '/type/attributes/0/declarations'
            );
            expectInvalidSchema(
                withContent({
                    kind: 'sequence',
                    particles: [{ kind: 'any', declarations: () => 'a' }],
                }),
                /Expected an array/v,
                '/type/content/particles/0/declarations()'
            );
        });

        test('Checks each declaration', () => {
            expectInvalidSchema(
                withContent({
                    kind: 'sequence',
                    particles: [
                        { kind: 'any', declarations: () => [{ kind: 'element', name: '1a' }] },
                    ],
                }),
                /is not an NCName/v,
                '/type/content/particles/0/declarations()/0/name'
            );
        });

        test('Rejects two declarations of one name', () => {
            expectInvalidSchema(
                withContent(
                    x.sequence([
                        x.any({
                            declarations: () => [
                                x.element('a', x.int()),
                                x.element('a', x.string()),
                            ],
                        }),
                    ])
                ),
                /Element `a` is declared twice/v,
                '/type/content/particles/0/declarations()/1'
            );
            expectInvalidSchema(
                root({
                    attributes: [
                        x.anyAttribute({
                            declarations: () => [
                                x.attribute('a', x.int(), { namespace: 'urn:a' }),
                                x.attribute('a', x.int(), { namespace: 'urn:a' }),
                            ],
                        }),
                    ],
                }),
                /Attribute `a` in `urn:a` is declared twice/v,
                '/type/attributes/0/declarations()/1'
            );
        });

        test('Rejects an unknown property', () => {
            expectInvalidSchema(
                withContent({
                    kind: 'sequence',
                    particles: [{ kind: 'any', process: 'lax' }],
                }),
                /Unknown property `process`/v,
                '/type/content/particles/0'
            );
            expectInvalidSchema(
                root({ attributes: [{ kind: 'anyAttribute', minOccurs: 0 }] }),
                /Unknown property `minOccurs`/v,
                '/type/attributes/0'
            );
        });

        test('Rejects a group in an all group', () => {
            expectInvalidSchema(
                withContent(x.all([x.sequence([])])),
                /An `all` group holds only elements and wildcards/v,
                '/type/content/particles/0'
            );
        });
    });

    suite('Nil, default and fixed', () => {
        test('Rejects nillable that is not a boolean', () => {
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: { kind: 'int' }, nillable: 1 },
                /Expected a boolean/v,
                '/nillable'
            );
        });

        test('Rejects both default and fixed', () => {
            expectInvalidSchema(
                x.element('a', x.int(), { default: '1', fixed: '1' }),
                /either `default` or `fixed`, not both/v,
                '/'
            );
            expectInvalidSchema(
                root({ attributes: [x.attribute('b', x.int(), { default: '1', fixed: '1' })] }),
                /either `default` or `fixed`/v,
                '/type/attributes/0'
            );
        });

        test('Rejects a value that is not valid for the type', () => {
            expectInvalidSchema(
                x.element('a', x.int(), { default: 'x' }),
                /`default` is not valid for the type: .*int/v,
                '/default'
            );
            expectInvalidSchema(
                root({ attributes: [x.attribute('b', x.int(), { fixed: '1.5' })] }),
                /`fixed` is not valid for the type/v,
                '/type/attributes/0/fixed'
            );
            expectInvalidSchema(
                { kind: 'element', name: 'a', type: { kind: 'int' }, default: 1 },
                /Expected a string/v,
                '/default'
            );
        });

        test('Rejects a value for an ID, but not for a list or union of IDs', () => {
            expectInvalidSchema(
                x.element('a', x.complex({ text: x.id() }), { default: 'i' }),
                /An `ID` can not have a `default`/v,
                '/default'
            );
            expectInvalidSchema(
                root({
                    attributes: [
                        x.attribute('b', { kind: 'ID', facets: { maxLength: 5 } }, { fixed: 'i' }),
                    ],
                }),
                /An `ID` can not have a `fixed`/v,
                '/type/attributes/0/fixed'
            );
            const element = root({
                attributes: [
                    x.attribute('b', x.list(x.id()), { fixed: 'i j' }),
                    x.attribute('c', x.union([x.id(), x.int()]), { default: 'i' }),
                ],
            }) as x.Element;
            expect(parse('<a/>', element)).to.deep.equal({ attributes: { b: ['i', 'j'], c: 'i' } });
        });

        test('Rejects a value for an element without text', () => {
            expectInvalidSchema(
                x.element('a', x.complex(), { default: '' }),
                /`default` needs a simple type or a complex type with `text`/v,
                '/default'
            );
            expectInvalidSchema(
                x.element('a', x.complex({ content: x.sequence([]) }), { fixed: 'x' }),
                /`fixed` needs a simple type/v,
                '/fixed'
            );
        });

        test('Rejects a required attribute with a default', () => {
            expectInvalidSchema(
                root({
                    attributes: [x.attribute('b', x.int(), { use: 'required', default: '1' })],
                }),
                /must not be required/v,
                '/type/attributes/0/default'
            );
        });

        test('Rejects a QName value whose prefix `namespaces` does not bind', () => {
            expectInvalidSchema(
                x.element('a', x.qname(), { default: 'p:q' }),
                /^`default` is not valid for the type: The prefix of QName "p:q" is not declared/v,
                '/default'
            );
            expectInvalidSchema(
                root({
                    attributes: [
                        x.attribute('b', x.list(x.qname()), {
                            fixed: 'p:q r:s',
                            namespaces: { p: 'urn:p' },
                        }),
                    ],
                }),
                /^`fixed` is not valid for the type: The prefix of QName "r:s"/v,
                '/type/attributes/0/fixed'
            );
        });

        test('Rejects namespaces that do not bind NCNames or the default to namespace names', () => {
            const reason =
                /^Expected an NCName prefix, or `''` for the default namespace, bound to a namespace name/v;
            expectInvalidSchema(
                { ...x.element('a', x.qname(), { default: 'q' }), namespaces: ['urn:p'] },
                /^Expected an object/v,
                '/namespaces'
            );
            expectInvalidSchema(
                x.element('a', x.qname(), { default: 'q', namespaces: { 'p:q': 'urn:p' } }),
                reason,
                '/namespaces/p:q'
            );
            expectInvalidSchema(
                root({
                    attributes: [
                        x.attribute('b', x.qname(), { default: 'q', namespaces: { '': '' } }),
                    ],
                }),
                reason,
                '/type/attributes/0/namespaces/'
            );
            expectInvalidSchema(
                { ...x.element('a', x.qname()), namespaces: { p: 1 } },
                reason,
                '/namespaces/p'
            );
        });

        test('Rejects a value of mixed content that can not be empty', () => {
            const required = x.complex({
                mixed: true,
                content: x.sequence([x.element('b', x.string())]),
            });
            for (const constraint of ['default', 'fixed']) {
                expectInvalidSchema(
                    x.element('a', required, { [constraint]: 'x' }),
                    new RegExp(
                        `^\`${constraint}\` of an element with mixed content needs content that may be empty`,
                        'v'
                    ),
                    `/${constraint}`
                );
            }
            expectInvalidSchema(
                x.element('a', required, { default: 'x', fixed: 'x' }),
                /either `default` or `fixed`, not both/v,
                '/'
            );
        });
    });
});
