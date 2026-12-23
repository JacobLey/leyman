import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, parseNode, x, XeneverInvalidSchemaError, XeneverValidationError } from 'xenever';

/**
 * Asserts parsing throws a validation error for the reason matched, at the location given.
 *
 * @param run - parses
 * @param reason - matches the message
 * @param location - where the error is
 */
const expectInvalid = (
    run: () => unknown,
    reason: RegExp,
    location: Record<string, number | string>
): void => {
    expect(run).to.throw(XeneverValidationError, reason).that.includes(location);
};

const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

suite('Content', () => {
    suite('Ordered children', () => {
        const list = x.element(
            'list',
            x.complex({
                ordered: true,
                content: x.choice([x.element('a', x.int()), x.element('b', x.string())], {
                    minOccurs: 0,
                    maxOccurs: 'unbounded',
                }),
            })
        );

        test('Keeps the document order of different elements', () => {
            expect(parse('<list> <a>1</a> <b>x</b> <a>2</a> </list>', list)).to.deep.equal({
                attributes: {},
                children: [
                    { name: 'a', value: 1 },
                    { name: 'b', value: 'x' },
                    { name: 'a', value: 2 },
                ],
            });
        });

        test('Is an empty array without children', () => {
            expect(parse('<list/>', list)).to.deep.equal({ attributes: {}, children: [] });
        });

        test('Names entries by key', () => {
            const keyed = x.element(
                'r',
                x.complex({
                    ordered: true,
                    content: x.sequence([x.element('a', x.int(), { key: 'first' })]),
                })
            );
            expect(parse('<r><a>1</a></r>', keyed).children).to.deep.equal([
                { name: 'first', value: 1 },
            ]);
        });

        test('Still validates the content model and rejects text', () => {
            const sequence = x.element(
                'r',
                x.complex({
                    ordered: true,
                    content: x.sequence([x.element('a', x.int()), x.element('b', x.int())]),
                })
            );
            expectInvalid(() => parse('<r><b>1</b></r>', sequence), /`b` is not expected here/v, {
                path: '/r/b',
            });
            expectInvalid(
                () => parse('<r><a>1</a>t<b>1</b></r>', sequence),
                /Text is not allowed in `r`/v,
                { path: '/r' }
            );
        });
    });

    suite('Mixed content', () => {
        const paragraph = x.element(
            'p',
            x.complex({
                mixed: true,
                content: x.sequence([x.element('b', x.string())], {
                    minOccurs: 0,
                    maxOccurs: 'unbounded',
                }),
            })
        );

        test('Keeps text, whitespace included, between elements in document order', () => {
            expect(parse('<p>Hello <b>big</b> <b>world</b>!</p>', paragraph)).to.deep.equal({
                attributes: {},
                children: [
                    { name: '#text', value: 'Hello ' },
                    { name: 'b', value: 'big' },
                    { name: '#text', value: ' ' },
                    { name: 'b', value: 'world' },
                    { name: '#text', value: '!' },
                ],
            });
        });

        test('Merges text across comments, with CDATA as text', () => {
            expect(parse('<p>a<!-- c -->b<![CDATA[<c>]]></p>', paragraph).children).to.deep.equal([
                { name: '#text', value: 'ab<c>' },
            ]);
        });

        test('Still validates the content model', () => {
            expectInvalid(() => parse('<p>a<i/></p>', paragraph), /`i` is not expected here/v, {
                path: '/p/i',
            });
        });
    });

    suite('Element wildcards', () => {
        const xmlOnly = { xml: 'http://www.w3.org/XML/1998/namespace' };
        const withE = { ...xmlOnly, e: 'urn:e' };
        const extensible = x.element(
            'r',
            x.complex({
                content: x.sequence([
                    x.element('a', x.int()),
                    x.any({ processContents: 'skip', minOccurs: 0, maxOccurs: 'unbounded' }),
                ]),
            })
        );

        test('Keeps the elements a wildcard allows as nodes under #any', () => {
            expect(
                parse(
                    '<r xmlns:e="urn:e"><a>1</a><e:x e:k="v" k="w">t<!-- c --><y/></e:x><z/></r>',
                    extensible
                )
            ).to.deep.equal({
                attributes: {},
                children: {
                    a: 1,
                    '#any': [
                        {
                            kind: 'element',
                            namespace: 'urn:e',
                            localName: 'x',
                            attributes: [
                                { namespace: 'urn:e', localName: 'k', value: 'v' },
                                { namespace: null, localName: 'k', value: 'w' },
                            ],
                            children: [
                                { kind: 'text', text: 't' },
                                {
                                    kind: 'element',
                                    namespace: null,
                                    localName: 'y',
                                    attributes: [],
                                    children: [],
                                    inScopeNamespaces: withE,
                                    location: { line: 1, column: 58, offset: 57, path: '/r/e:x/y' },
                                },
                            ],
                            inScopeNamespaces: withE,
                            location: { line: 1, column: 28, offset: 27, path: '/r/e:x' },
                        },
                        {
                            kind: 'element',
                            namespace: null,
                            localName: 'z',
                            attributes: [],
                            children: [],
                            inScopeNamespaces: withE,
                            location: { line: 1, column: 68, offset: 67, path: '/r/z' },
                        },
                    ],
                },
            });
        });

        test('Keeps the namespaces in scope at each node, default namespace under an empty prefix', () => {
            const [node] = parse(
                '<r><a>1</a><x xmlns="urn:d" xmlns:p="urn:p"><y>p:t</y></x></r>',
                extensible
            ).children['#any']!;
            expect(node!.inScopeNamespaces).to.deep.equal({ ...xmlOnly, '': 'urn:d', p: 'urn:p' });
        });

        test('Shares one frozen record between nodes that declare no namespaces', () => {
            const [node] = parse('<r><a>1</a><x xmlns:p="urn:p"><y/></x></r>', extensible).children[
                '#any'
            ]!;
            const [child] = node!.children as x.XmlNode[];
            expect(child!.inScopeNamespaces).to.equal(node!.inScopeNamespaces);
            expect(Object.isFrozen(node!.inScopeNamespaces)).to.equal(true);
        });

        test('Is an array even for one occurrence, and absent when unmatched', () => {
            const one = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.any({ processContents: 'skip', minOccurs: 0 })]),
                })
            );
            expect(parse('<r><z/></r>', one).children['#any']).to.have.length(1);
            expect(parse('<r/>', one).children).to.deep.equal({});
        });

        test('Prefers a declared element that can match at that point', () => {
            const either = x.element(
                'r',
                x.complex({
                    content: x.choice(
                        [x.element('a', x.int()), x.any({ processContents: 'skip' })],
                        {
                            maxOccurs: 'unbounded',
                        }
                    ),
                })
            );
            expect(parse('<r><a>1</a><b/></r>', either).children).to.deep.equal({
                a: [1],
                '#any': [
                    {
                        kind: 'element',
                        namespace: null,
                        localName: 'b',
                        attributes: [],
                        children: [],
                        inScopeNamespaces: xmlOnly,
                        location: { line: 1, column: 12, offset: 11, path: '/r/b' },
                    },
                ],
            });
        });

        test('Lets a wildcard match a declared name where the declaration can not', () => {
            const before = x.element(
                'r',
                x.complex({
                    content: x.sequence([
                        x.any({ processContents: 'skip' }),
                        x.element('a', x.int()),
                    ]),
                })
            );
            expect(parse('<r><a>not an int</a><a>1</a></r>', before).children).to.deep.equal({
                '#any': [
                    {
                        kind: 'element',
                        namespace: null,
                        localName: 'a',
                        attributes: [],
                        children: [{ kind: 'text', text: 'not an int' }],
                        inScopeNamespaces: xmlOnly,
                        location: { line: 1, column: 4, offset: 3, path: '/r/a[1]' },
                    },
                ],
                a: 1,
            });
        });

        test('Allows only the listed namespaces', () => {
            const listed = x.element(
                'r',
                x.complex({
                    content: x.sequence([
                        x.any({
                            processContents: 'skip',
                            namespace: ['urn:a', null],
                            minOccurs: 0,
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            expect(parse('<r><x xmlns="urn:a"/><y/></r>', listed).children['#any']).to.have.length(
                2
            );
            expectInvalid(
                () => parse('<r><x xmlns="urn:b"/></r>', listed),
                /not expected here; expected an element in `urn:a` or no namespace or the end of `r`/v,
                { path: '/r/x' }
            );
        });

        test('Allows any namespace but the listed ones', () => {
            const other = x.element(
                'r',
                x.complex({
                    content: x.sequence([
                        x.any({ processContents: 'skip', notNamespace: [null], minOccurs: 0 }),
                    ]),
                })
            );
            expect(parse('<r><x xmlns="urn:a"/></r>', other).children['#any']).to.have.length(1);
            expectInvalid(
                () => parse('<r><x/></r>', other),
                /expected an element not in no namespace or the end of `r`/v,
                { path: '/r/x' }
            );
        });

        test('Allows any namespace for an empty notNamespace', () => {
            const anyOther = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.any({ processContents: 'skip', notNamespace: [] })]),
                })
            );
            expect(parse('<r><x/></r>', anyOther).children['#any']).to.have.length(1);
        });

        test('Names a missing wildcard element', () => {
            const required = x.element(
                'r',
                x.complex({ content: x.sequence([x.any({ processContents: 'skip' })]) })
            );
            expectInvalid(() => parse('<r/>', required), /`r` is missing any element/v, {
                path: '/r',
            });
        });

        test('Is allowed in an all group', () => {
            const all = x.element(
                'r',
                x.complex({
                    content: x.all([x.any({ processContents: 'skip' }), x.element('a', x.int())]),
                })
            );
            expect(parse('<r><a>1</a><b/></r>', all).children['#any']).to.have.length(1);
        });

        test('Enters ordered children as #any', () => {
            const ordered = x.element(
                'r',
                x.complex({
                    ordered: true,
                    content: x.sequence([
                        x.any({ processContents: 'skip' }),
                        x.element('a', x.int()),
                    ]),
                })
            );
            expect(parse('<r><b/><a>1</a></r>', ordered).children).to.deep.equal([
                {
                    name: '#any',
                    value: {
                        kind: 'element',
                        namespace: null,
                        localName: 'b',
                        attributes: [],
                        children: [],
                        inScopeNamespaces: xmlOnly,
                        location: { line: 1, column: 4, offset: 3, path: '/r/b' },
                    },
                },
                { name: 'a', value: 1 },
            ]);
        });

        test('Matches nothing when it allows no namespace', () => {
            const optional = x.element(
                'r',
                x.complex({
                    content: x.sequence([
                        x.any({ namespace: [], minOccurs: 0 }),
                        x.element('a', x.int()),
                    ]),
                })
            );
            expect(parse('<r><a>1</a></r>', optional)).to.deep.equal({
                attributes: {},
                children: { a: 1 },
            });
            expectInvalid(
                () => parse('<r><b/><a>1</a></r>', optional),
                /^Element `b` is not expected here; expected `a` \(/v,
                { path: '/r/b' }
            );
            const required = x.element(
                'r',
                x.complex({ content: x.sequence([x.any({ namespace: [] })]) })
            );
            expectInvalid(
                () => parse('<r/>', required),
                /^Element `r` can not be valid: its content needs an element that can never occur/v,
                { path: '/r' }
            );
            expectInvalid(
                () => parse('<r><b/></r>', required),
                /^Element `b` is not expected here \(/v,
                {
                    path: '/r/b',
                }
            );
        });
    });

    suite('Attribute wildcards', () => {
        const open = x.element(
            'r',
            x.complex({
                attributes: [
                    x.attribute('id', x.int()),
                    x.anyAttribute({ processContents: 'skip', notNamespace: [null] }),
                ],
            })
        );

        test('Keeps undeclared attributes it allows under #any, after declared ones', () => {
            const value = parse('<r xmlns:e="urn:e" e:b="2" id="1" e:a=" x "/>', open);
            expect(value).to.deep.equal({
                attributes: {
                    id: 1,
                    '#any': [
                        { namespace: 'urn:e', localName: 'b', value: '2' },
                        { namespace: 'urn:e', localName: 'a', value: ' x ' },
                    ],
                },
            });
            expect(Object.keys(value.attributes)).to.deep.equal(['id', '#any']);
        });

        test('Leaves #any out when no attribute matched', () => {
            expect(parse('<r/>', open).attributes).to.deep.equal({});
        });

        test('Rejects an attribute it does not allow', () => {
            expectInvalid(() => parse('<r other="1"/>', open), /`other` is not declared on `r`/v, {
                path: '/r/@other',
            });
        });

        test('Allows no undeclared attribute when it allows no namespace', () => {
            const closed = x.element(
                'r',
                x.complex({
                    attributes: [x.attribute('id', x.int()), x.anyAttribute({ namespace: [] })],
                })
            );
            expect(parse('<r id="1"/>', closed).attributes).to.deep.equal({ id: 1 });
            expectInvalid(
                () => parse('<r xmlns:e="urn:e" e:b="2"/>', closed),
                /`e:b` is not declared on `r`/v,
                { path: '/r/@e:b' }
            );
        });

        test('Never matches xsi attributes', () => {
            const anything = x.element(
                'r',
                x.complex({ attributes: [x.anyAttribute({ processContents: 'skip' })] })
            );
            expect(() => parse(`<r ${xsi} xsi:type="t"/>`, anything)).to.throw(
                XeneverValidationError,
                /^`xsi:type` names `t`, which is not a type `r` may have/v
            );
            expect(
                parse(`<r ${xsi} xsi:schemaLocation="a b"/>`, anything).attributes
            ).to.deep.equal({});
        });
    });

    suite('Counted and grouped particles', () => {
        test('Names once what several branches expect next', () => {
            const optional = (name: string): x.Element =>
                x.element(name, x.string(), { minOccurs: 0 });
            const schema = x.element(
                'r',
                x.complex({
                    ordered: true,
                    content: x.sequence([
                        x.choice([
                            x.sequence([x.element('a', x.string()), optional('b')]),
                            x.sequence([x.element('a', x.string()), optional('c')]),
                        ]),
                        x.element('d', x.string()),
                    ]),
                })
            );
            expectInvalid(
                () => parse('<r><a/><z/></r>', schema),
                /^Element `z` is not expected here; expected `b`, `c` or `d` /v,
                { path: '/r/z' }
            );
        });

        test('Nothing is valid where a choice without branches must occur', () => {
            const schema = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.element('a', x.string()), x.choice([])]),
                })
            );
            expectInvalid(
                () => parse('<r/>', schema),
                /^Element `r` can not be valid: its content needs an element that can never occur/v,
                { path: '/r' }
            );
        });

        test('Keeps each branch of a choice of counts of one element', () => {
            const counted = x.element(
                'r',
                x.complex({
                    content: x.choice([
                        x.element('a', x.int(), { minOccurs: 1, maxOccurs: 2 }),
                        x.element('a', x.int(), { minOccurs: 4, maxOccurs: 5 }),
                    ]),
                })
            );
            for (const count of [1, 2, 4, 5]) {
                expect(
                    () => parse(`<r>${'<a>1</a>'.repeat(count)}</r>`, counted),
                    String(count)
                ).not.to.throw();
            }
            expectInvalid(
                () => parse(`<r>${'<a>1</a>'.repeat(3)}</r>`, counted),
                /is missing `a`/v,
                {
                    path: '/r',
                }
            );
        });

        test('Keeps each branch of a choice of sequences, one a prefix of the other', () => {
            const element = (name: string): x.Element => x.element(name, x.int());
            const prefixed = x.element(
                'r',
                x.complex({
                    content: x.choice([
                        x.sequence([element('a'), element('b')]),
                        x.sequence([element('a'), element('b'), element('c')]),
                    ]),
                })
            );
            expect(() => parse('<r><a>1</a><b>1</b></r>', prefixed)).not.to.throw();
            expect(() => parse('<r><a>1</a><b>1</b><c>1</c></r>', prefixed)).not.to.throw();
        });

        test('Needs the elements of a required all group', () => {
            const all = x.element('r', x.complex({ content: x.all([x.element('a', x.int())]) }));
            expect(parse('<r><a>1</a></r>', all).children).to.deep.equal({ a: 1 });
            expectInvalid(() => parse('<r/>', all), /^Element `r` is missing `a`/v, { path: '/r' });
        });

        test('Names a wildcard excluding no namespace as any element', () => {
            expectInvalid(
                () =>
                    parse(
                        '<r/>',
                        x.element(
                            'r',
                            x.complex({ content: x.sequence([x.any({ notNamespace: [] })]) })
                        )
                    ),
                /^Element `r` is missing any element \(at/v,
                { path: '/r' }
            );
        });
    });

    suite('Bounds', () => {
        /**
         * How many bytes parsing leaves in use.
         *
         * @param run - parses
         * @returns the growth of the heap, garbage collected
         */
        const retained = (run: () => void): number => {
            setFlagsFromString('--expose-gc');
            const collect = runInNewContext('gc') as () => void;
            collect();
            const before = process.memoryUsage().heapUsed;
            run();
            collect();
            return process.memoryUsage().heapUsed - before;
        };

        const megabyte = 2 ** 20;

        /**
         * A document of empty elements.
         *
         * @param names - of the elements
         * @returns `r` with the elements in it
         */
        const documentOf = (names: readonly string[]): string => {
            const children = names.map(name => `<${name}/>`);
            return `<r>${children.join('')}</r>`;
        };

        test('Keeps nothing of the names of unexpected elements', () => {
            const schema = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.element('a', x.string(), { minOccurs: 0 })]),
                })
            );
            const growth = retained(() => {
                for (let index = 0; index < 20; index++) {
                    const name = `n${index}${'x'.repeat(megabyte)}`;
                    expect(() => parse(`<r><${name}/></r>`, schema)).to.throw(
                        XeneverValidationError
                    );
                }
            });
            parse('<r/>', schema);
            expect(growth).to.be.lessThan(4 * megabyte);
        });

        test('Keeps nothing of the names a wildcard matches', () => {
            const schema = x.element(
                'r',
                x.complex({
                    content: x.sequence([
                        x.any({ processContents: 'skip', maxOccurs: 'unbounded' }),
                    ]),
                })
            );
            const growth = retained(() => {
                for (let index = 0; index < 20; index++) {
                    parse(`<r><n${index}${'x'.repeat(megabyte)}/></r>`, schema);
                }
            });
            parse('<r><a/></r>', schema);
            expect(growth).to.be.lessThan(4 * megabyte);
        });

        test('Keeps a bounded part of the orders an all group occurs in', () => {
            const names = Array.from({ length: 200 }, (_, index) => `e${index}`);
            const schema = x.element(
                'r',
                x.complex({ content: x.all(names.map(name => x.element(name, x.string()))) })
            );
            const growth = retained(() => {
                for (let stride = 1; stride < 200; stride++) {
                    if (stride % 2 === 0 || stride % 5 === 0) {
                        continue;
                    }
                    // A stride with no factor in common with the length visits each name once.
                    const order = names.map((_, index) => names[(index * stride) % names.length]!);
                    parse(documentOf(order), schema);
                }
            });
            parse(documentOf(names), schema);
            expect(growth).to.be.lessThan(8 * megabyte);
        });

        test('Reads a long sequence of optional elements', () => {
            const names = Array.from({ length: 1500 }, (_, index) => `e${index}`);
            const schema = x.element(
                'r',
                x.complex({
                    content: x.sequence(
                        names.map(name => x.element(name, x.string(), { minOccurs: 0 }))
                    ),
                })
            );
            const value: unknown = parse(documentOf(names), schema);
            expect(value).to.deep.equal({
                attributes: {},
                children: Object.fromEntries(names.map(name => [name, ''])),
            });
        });
    });

    suite('Wildcard processContents', () => {
        const note = x.element('note', x.int());
        const flag = x.attribute('flag', x.boolean(), { namespace: 'urn:f', fixed: 'true' });
        const wrap = <const P extends x.Particle>(wildcard: P) =>
            x.element('r', x.complex({ content: x.sequence([wildcard]) }));
        const withAttributes = <const A extends x.AnyAttribute>(wildcard: A) =>
            x.element('r', x.complex({ attributes: [wildcard] }));

        test('Is strict by default, so an element needs a declaration', () => {
            expectInvalid(
                () => parse('<r><other/></r>', wrap(x.any())),
                /`other` is not declared, which the strict wildcard matching it needs/v,
                { path: '/r/other' }
            );
        });

        test('Validates a strict match against its declaration, keeping it as a node', () => {
            const strict = wrap(x.any({ declarations: () => [note] }));
            expect(parse('<r><note> 1 </note></r>', strict).children['#any']).to.deep.equal([
                {
                    kind: 'element',
                    namespace: null,
                    localName: 'note',
                    attributes: [],
                    children: [{ kind: 'text', text: ' 1 ' }],
                    inScopeNamespaces: { xml: 'http://www.w3.org/XML/1998/namespace' },
                    location: { line: 1, column: 4, offset: 3, path: '/r/note' },
                },
            ]);
            expectInvalid(() => parse('<r><note>x</note></r>', strict), /not a valid int/v, {
                path: '/r/note',
            });
        });

        test('Validates a lax match only when declared', () => {
            const lax = wrap(
                x.any({ processContents: 'lax', declarations: () => [note], maxOccurs: 2 })
            );
            expect(
                parse('<r><note>1</note><other>x</other></r>', lax).children['#any']
            ).to.have.length(2);
            expectInvalid(() => parse('<r><note>x</note></r>', lax), /not a valid int/v, {
                path: '/r/note',
            });
        });

        test('Validates nothing when skipped', () => {
            const skip = wrap(x.any({ processContents: 'skip' }));
            expect(parse('<r><note>x</note></r>', skip).children['#any']).to.have.length(1);
        });

        test('Rejects `declarations`, `types` and `anyType` on a wildcard that skips what it matches', () => {
            for (const [property, options] of [
                ['declarations', { declarations: () => [note] }],
                ['types', { types: () => [] }],
                ['anyType', { anyType: () => x.complex({}) as never }],
            ] as const) {
                expect(() => parse('<r/>', wrap(x.any({ processContents: 'skip', ...options }))))
                    .to.throw(XeneverInvalidSchemaError)
                    .that.includes({ path: `/type/content/particles/0/${property}` })
                    .and.has.property(
                        'message',
                        `A wildcard that skips what it matches validates nothing, so it can't have \`${property}\` (at /type/content/particles/0/${property})`
                    );
            }
        });

        test('Validates an element without a declaration as the type its xsi:type names', () => {
            const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
            const small = x.named('Small', x.int({ maxInclusive: 5 }));
            const shape = x.complex({ name: 'Shape', attributes: [x.attribute('id', x.int())] });
            for (const processContents of ['lax', 'strict'] as const) {
                const open = wrap(
                    x.any({ processContents, types: () => [small, shape], maxOccurs: 'unbounded' })
                );
                const document = (body: string): string => `<r ${xsi} ${xs}>${body}</r>`;
                expect(
                    parse(
                        document(
                            '<a xsi:type="Small">5</a><b xsi:type="Shape" id="1"/><c xsi:type="xs:date">2026-12-07</c><d xsi:type="xs:anyType"><e/></d>'
                        ),
                        open
                    ).children['#any']
                ).to.have.length(4);
                for (const [body, reason] of [
                    ['<a xsi:type="Small">6</a>', /maxInclusive/v],
                    ['<b xsi:type="Shape" id="x"/>', /not a valid int/v],
                    ['<c xsi:type="xs:date">7</c>', /not a valid date/v],
                    ['<d xsi:type="Other"/>', /which is not a type `d` may have/v],
                ] as const) {
                    expect(() => parse(document(body), open)).to.throw(
                        XeneverValidationError,
                        reason
                    );
                }
            }
        });

        suite('Lax assessment as xs:anyType', () => {
            const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
            const size = x.attribute('size', x.int(), { namespace: 'urn:f' });
            const anyType: x.ComplexType = x.complex({
                name: 'anyType',
                namespace: 'http://www.w3.org/2001/XMLSchema',
                mixed: true,
                attributes: [
                    x.anyAttribute({ processContents: 'lax', declarations: () => [size] }),
                ],
                content: x.sequence([
                    x.any({
                        processContents: 'lax',
                        declarations: () => [note],
                        anyType: () => anyType,
                        minOccurs: 0,
                        maxOccurs: 'unbounded',
                    }),
                ]),
            });
            const document = (body: string): string =>
                `<r ${xsi} ${xs} xmlns:f="urn:f" xmlns:o="urn:o">${body}</r>`;

            test('Validates the declared elements and attributes an undeclared element holds, however deep', () => {
                // Limited to `urn:o`, where `note` and `f:size` aren't: `xs:anyType` validates them all the same.
                const lax = wrap(
                    x.any({ processContents: 'lax', namespace: ['urn:o'], anyType: () => anyType })
                );
                expect(
                    parse(document('<o:a f:size="1"><o:b><note>1</note></o:b>t</o:a>'), lax)
                        .children['#any']
                ).to.have.length(1);
                expectInvalid(
                    () => parse(document('<o:a><o:b><note>x</note></o:b></o:a>'), lax),
                    /not a valid int/v,
                    { path: '/r/o:a/o:b/note' }
                );
                expectInvalid(
                    () => parse(document('<o:a><o:b f:size="x"/></o:a>'), lax),
                    /not a valid int/v,
                    { path: '/r/o:a/o:b/@f:size' }
                );
            });

            test('Validates as xs:anyType an element whose xsi:type names it, even for a strict wildcard', () => {
                const strict = wrap(x.any({ anyType: () => anyType }));
                expectInvalid(
                    () =>
                        parse(document('<o:a xsi:type="xs:anyType"><note>x</note></o:a>'), strict),
                    /not a valid int/v,
                    { path: '/r/o:a/note' }
                );
                expectInvalid(
                    () => parse(document('<o:a/>'), strict),
                    /`o:a` is not declared, which the strict wildcard matching it needs/v,
                    { path: '/r/o:a' }
                );
            });

            test('Ignores xsi:nil on an undeclared element it validates', () => {
                const lax = wrap(x.any({ processContents: 'lax', anyType: () => anyType }));
                expect(
                    parse(document('<o:a xsi:nil="maybe">t<note>1</note></o:a>'), lax).children[
                        '#any'
                    ]
                ).to.have.length(1);
                expectInvalid(
                    () => parse(document('<o:a xsi:nil="true"><note>x</note></o:a>'), lax),
                    /not a valid int/v,
                    { path: '/r/o:a/note' }
                );
            });

            test('Takes `anyType` from whichever wildcard that may match has it', () => {
                const either = wrap(
                    x.choice([
                        x.any({ processContents: 'lax' }),
                        x.any({ processContents: 'lax', anyType: () => anyType }),
                    ])
                );
                expectInvalid(
                    () => parse(document('<o:a><note>x</note></o:a>'), either),
                    /not a valid int/v,
                    { path: '/r/o:a/note' }
                );
            });

            test('Validates nothing an undeclared element holds without `anyType`', () => {
                const lax = wrap(x.any({ processContents: 'lax', declarations: () => [note] }));
                expect(
                    parse(document('<o:a xsi:type="xs:anyType"><note>x</note></o:a>'), lax)
                        .children['#any']
                ).to.have.length(1);
                expect(
                    parse(document('<o:a f:size="x"><note>x</note></o:a>'), lax).children['#any']
                ).to.have.length(1);
            });

            test('Rejects an `anyType` that is not a function returning xs:anyType', () => {
                expect(() => parse('<r/>', wrap(x.any({ anyType: anyType as never }))))
                    .to.throw(XeneverInvalidSchemaError, /^Expected `anyType` to be a function/v)
                    .that.includes({ path: '/type/content/particles/0/anyType' });
                for (const wrong of [
                    null,
                    x.string(),
                    x.complex({ name: 'anyType' }),
                    x.complex({ name: 'other', namespace: 'http://www.w3.org/2001/XMLSchema' }),
                ]) {
                    expect(() => parse('<r/>', wrap(x.any({ anyType: () => wrong as never }))))
                        .to.throw(
                            XeneverInvalidSchemaError,
                            /^Expected `xs:anyType`: a complex type named `anyType` in the XML Schema namespace/v
                        )
                        .that.includes({ path: '/type/content/particles/0/anyType()' });
                }
                expect(() =>
                    parse(
                        '<r/>',
                        wrap(
                            x.any({
                                anyType: () =>
                                    x.complex({
                                        name: 'anyType',
                                        namespace: 'http://www.w3.org/2001/XMLSchema',
                                    }),
                            })
                        )
                    )
                )
                    .to.throw(XeneverInvalidSchemaError, /needs `xs:anyType`'s shape/v)
                    .that.includes({ path: '/type/content/particles/0/anyType()' });
            });
        });

        test('Leaves xsi:type unread where a wildcard skips what it matches', () => {
            expect(
                parse(
                    `<r ${xsi}><other xsi:type="t"/></r>`,
                    wrap(x.any({ processContents: 'skip' }))
                ).children['#any']
            ).to.have.length(1);
        });

        test('Takes the strongest of the wildcards that may match, and any of their declarations', () => {
            const either = wrap(
                x.choice([
                    x.any({ processContents: 'lax' }),
                    x.any({ processContents: 'skip' }),
                    x.any({ processContents: 'strict', declarations: () => [note] }),
                ])
            );
            expectInvalid(() => parse('<r><note>x</note></r>', either), /not a valid int/v, {
                path: '/r/note',
            });
            expectInvalid(() => parse('<r><other/></r>', either), /strict wildcard/v, {
                path: '/r/other',
            });
            const strictFirst = wrap(
                x.choice([
                    x.any({ processContents: 'strict', declarations: () => [note] }),
                    x.any({ processContents: 'skip' }),
                ])
            );
            expectInvalid(() => parse('<r><other/></r>', strictFirst), /strict wildcard/v, {
                path: '/r/other',
            });
        });

        test('Takes the type xsi:type names from whichever wildcard that may match lists it', () => {
            const small = x.named('Small', x.int({ maxInclusive: 5 }));
            const shape = x.complex({ name: 'Shape', attributes: [x.attribute('id', x.int())] });
            const either = wrap(
                x.choice([
                    x.any({ processContents: 'lax', types: () => [small] }),
                    x.any({ processContents: 'lax', types: () => [shape] }),
                ])
            );
            expectInvalid(
                () => parse(`<r ${xsi}><b xsi:type="Shape" id="x"/></r>`, either),
                /not a valid int/v,
                { path: '/r/b/@id' }
            );
        });

        // Each test below names a built-in type no other test gives an element without a declaration: the
        // declaration made for one is kept for the next element of its type, even in the next test.
        test('Rejects a built-in type name in another namespace for an element without a declaration', () => {
            expectInvalid(
                () =>
                    parse(
                        `<r ${xsi} xmlns:o="urn:o"><c xsi:type="o:gMonthDay">--12-07</c></r>`,
                        wrap(x.any({ processContents: 'lax' }))
                    ),
                /which is not a type `c` may have/v,
                { path: '/r/c/@xsi:type' }
            );
        });

        test('Ignores xsi:nil on an element without a declaration, validating it as its type', () => {
            const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
            const lax = wrap(x.any({ processContents: 'lax', maxOccurs: 'unbounded' }));
            expectInvalid(
                () => parse(`<r ${xsi} ${xs}><c xsi:type="xs:gYear" xsi:nil="true"/></r>`, lax),
                /^"" is not a valid gYear/v,
                { path: '/r/c' }
            );
            expect(
                parse(
                    `<r ${xsi} ${xs}><c xsi:type="xs:gYear" xsi:nil="maybe">2026</c><d xsi:nil="true">t</d></r>`,
                    lax
                ).children['#any']
            ).to.have.length(2);
        });

        test('Is strict by default for attributes, so an attribute needs a declaration', () => {
            expectInvalid(
                () => parse('<r xmlns:f="urn:f" f:other="1"/>', withAttributes(x.anyAttribute())),
                /`f:other` is not declared, which the strict attribute wildcard of `r` needs/v,
                { path: '/r/@f:other' }
            );
        });

        test('Validates a strict attribute match against its declaration, keeping it as written', () => {
            const strict = withAttributes(x.anyAttribute({ declarations: () => [flag] }));
            expect(parse('<r xmlns:f="urn:f" f:flag="1"/>', strict).attributes).to.deep.equal({
                '#any': [{ namespace: 'urn:f', localName: 'flag', value: '1' }],
            });
            expectInvalid(
                () => parse('<r xmlns:f="urn:f" f:flag="yes"/>', strict),
                /not a valid boolean/v,
                {
                    path: '/r/@f:flag',
                }
            );
            expectInvalid(
                () => parse('<r xmlns:f="urn:f" f:flag="0"/>', strict),
                /must be "true"/v,
                {
                    path: '/r/@f:flag',
                }
            );
        });

        test('Validates a lax attribute match only when declared, and nothing when skipped', () => {
            const lax = withAttributes(
                x.anyAttribute({ processContents: 'lax', declarations: () => [flag] })
            );
            expect(parse('<r xmlns:f="urn:f" other="x"/>', lax).attributes['#any']).to.have.length(
                1
            );
            expectInvalid(
                () => parse('<r xmlns:f="urn:f" f:flag="yes"/>', lax),
                /not a valid boolean/v,
                {
                    path: '/r/@f:flag',
                }
            );
            const skip = withAttributes(x.anyAttribute({ processContents: 'skip' }));
            expect(
                parse('<r xmlns:f="urn:f" f:flag="yes"/>', skip).attributes['#any']
            ).to.have.length(1);
        });

        test('Rejects `declarations` on an attribute wildcard that skips what it matches', () => {
            expect(() =>
                parse(
                    '<r/>',
                    withAttributes(
                        x.anyAttribute({ processContents: 'skip', declarations: () => [flag] })
                    )
                )
            )
                .to.throw(XeneverInvalidSchemaError)
                .that.includes({ path: '/type/attributes/0/declarations' })
                .and.has.property(
                    'message',
                    "A wildcard that skips what it matches validates nothing, so it can't have `declarations` (at /type/attributes/0/declarations)"
                );
        });
    });

    suite('parseNode', () => {
        const envelope = x.element(
            'envelope',
            x.complex({ content: x.sequence([x.any({ processContents: 'skip' })]) })
        );
        const quote = x.element(
            'quote',
            x.complex({
                attributes: [x.attribute('currency', x.token({ length: 3 }))],
                content: x.sequence([
                    x.element('price', x.decimal(), { namespace: 'urn:q' }),
                    x.element('kind', x.qname(), { minOccurs: 0, namespace: 'urn:q' }),
                ]),
            }),
            { namespace: 'urn:q' }
        );

        /**
         * Parses an envelope.
         *
         * @param body - XML of the element in it
         * @returns the element, as the wildcard kept it
         */
        const nodeOf = (body: string): x.XmlNode =>
            parse(`<envelope xmlns:q="urn:q" xmlns:k="urn:k">\n${body}</envelope>`, envelope)
                .children['#any'][0]!;

        test('Reads an element a wildcard kept as its declaration says', () => {
            const value = parseNode(
                nodeOf(
                    '<q:quote currency="EUR"> <q:price>1.50</q:price><q:kind>k:spot</q:kind></q:quote>'
                ),
                quote
            );
            expectTypeOf(value).toEqualTypeOf<x.Infer<typeof quote>>();
            expect(value).to.deep.equal({
                attributes: { currency: 'EUR' },
                children: { price: '1.5', kind: { namespace: 'urn:k', localName: 'spot' } },
            });
        });

        test('Resolves a QName with the namespaces declared inside it', () => {
            const { children } = parseNode(
                nodeOf(
                    '<q:quote><q:price>1</q:price><q:kind xmlns:k="urn:other">k:spot</q:kind></q:quote>'
                ),
                quote
            );
            expect(children.kind).to.deep.equal({ namespace: 'urn:other', localName: 'spot' });
        });

        test('Reads a node that was JSON', () => {
            const json = JSON.stringify(nodeOf('<q:quote><q:price>1</q:price></q:quote>'));
            const node = JSON.parse(json) as x.XmlNode;
            expect(parseNode(node, quote).children).to.deep.equal({ price: '1' });
        });

        test('Says where in the document an element, attribute or text is wrong', () => {
            expectInvalid(
                () => parseNode(nodeOf('<q:quote><q:price>x</q:price></q:quote>'), quote),
                /not a valid decimal/v,
                { line: 2, column: 10, path: '/envelope/q:quote/q:price' }
            );
            expectInvalid(
                () =>
                    parseNode(
                        nodeOf('<q:quote currency="E"><q:price>1</q:price></q:quote>'),
                        quote
                    ),
                /^"E" has length 1, expected exactly 3/v,
                { line: 2, column: 1, path: '/envelope/q:quote/@currency' }
            );
            expectInvalid(
                () => parseNode(nodeOf('<q:quote>a<q:price>1</q:price></q:quote>'), quote),
                /^Text is not allowed in `quote`/v,
                { line: 2, column: 1, path: '/envelope/q:quote' }
            );
        });

        test('Rejects an element of another name', () => {
            expectInvalid(
                () => parseNode(nodeOf('<q:other/>'), quote),
                /^Expected the element `quote` in `urn:q`, not `other` in `urn:q`/v,
                { path: '/envelope/q:other' }
            );
        });

        test('Leaves an IDREF to the document it is from', () => {
            const reference = x.element('reference', x.idref());
            expect(parseNode(nodeOf('<reference>elsewhere</reference>'), reference)).to.equal(
                'elsewhere'
            );
            const ids = x.element(
                'ids',
                x.complex({
                    content: x.sequence([x.element('id', x.id(), { maxOccurs: 'unbounded' })]),
                })
            );
            expectInvalid(
                () => parseNode(nodeOf('<ids><id>a</id><id>a</id></ids>'), ids),
                /`?a`?/v,
                { path: '/envelope/ids/id[2]' }
            );
        });
    });

    suite('Nil', () => {
        const price = x.element(
            'price',
            x.complex({ attributes: [x.attribute('currency', x.token())], text: x.decimal() }),
            { nillable: true }
        );

        test('Reads xsi:nil="true" as null, dropping the attributes', () => {
            expect(parse(`<price ${xsi} currency="EUR" xsi:nil="true"/>`, price)).to.equal(null);
            expect(parse(`<price ${xsi} xsi:nil=" 1 "></price>`, price)).to.equal(null);
        });

        test('Reads xsi:nil="false" as usual', () => {
            expect(parse(`<price ${xsi} xsi:nil="0">1.0</price>`, price)).to.deep.equal({
                attributes: {},
                text: '1',
            });
        });

        test('Reads a nillable simple-typed element', () => {
            const count = x.element('n', x.int(), { nillable: true });
            expect(parse(`<n ${xsi} xsi:nil="true"/>`, count)).to.equal(null);
            expect(parse('<n>1</n>', count)).to.equal(1);
        });

        test('Still validates the attributes of a nil element', () => {
            expectInvalid(
                () => parse(`<price ${xsi} xsi:nil="true" other="1"/>`, price),
                /`other` is not declared/v,
                { path: '/price/@other' }
            );
        });

        test('Rejects a nil element that is not empty', () => {
            expectInvalid(
                () => parse(`<price ${xsi} xsi:nil="true"> </price>`, price),
                /`price` is `xsi:nil`, so must be empty/v,
                { path: '/price', column: 77 }
            );
            const nested = x.element(
                'r',
                x.complex({ content: x.sequence([x.element('a', x.int())]) }),
                { nillable: true }
            );
            expectInvalid(
                () => parse(`<r ${xsi} xsi:nil="true"><a>1</a></r>`, nested),
                /`r` is `xsi:nil`, so must be empty/v,
                { path: '/r/a' }
            );
        });

        test('Rejects an xsi:nil that is not a boolean', () => {
            expectInvalid(() => parse(`<price ${xsi} xsi:nil="yes"/>`, price), /boolean/v, {
                path: '/price/@xsi:nil',
            });
        });

        test('Rejects a nil element with a fixed value', () => {
            const fixed = x.element('n', x.int(), { nillable: true, fixed: '1' });
            expectInvalid(
                () => parse(`<n ${xsi} xsi:nil="true"/>`, fixed),
                /`n` has a fixed value, so must not be `xsi:nil`/v,
                { path: '/n/@xsi:nil' }
            );
        });

        test('Reads a nil child as null', () => {
            const parent = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.element('a', x.int(), { nillable: true })]),
                })
            );
            expect(parse(`<r ${xsi}><a xsi:nil="true"/></r>`, parent).children).to.deep.equal({
                a: null,
            });
        });
    });

    suite('Default and fixed values', () => {
        test('Reads an absent attribute as its default or fixed value', () => {
            const declaration = x.element(
                'r',
                x.complex({
                    attributes: [
                        x.attribute('a', x.int(), { default: '01' }),
                        x.attribute('b', x.list(x.int()), { fixed: '1 2' }),
                        x.attribute('c', x.int()),
                    ],
                })
            );
            const read = parse('<r/>', declaration);
            expect(read).to.deep.equal({ attributes: { a: 1, b: [1, 2] } });
            expect(parse('<r a="5" c="3"/>', declaration).attributes).to.deep.equal({
                a: 5,
                b: [1, 2],
                c: 3,
            });
            // Each read gets its own value.
            expect(parse('<r/>', declaration).attributes.b).not.to.equal(read.attributes.b);
        });

        test('Compares a present fixed attribute as a value', () => {
            const declaration = x.element(
                'r',
                x.complex({ attributes: [x.attribute('v', x.double(), { fixed: 'NaN' })] })
            );
            expect(Number.isNaN(parse('<r v=" NaN "/>', declaration).attributes.v)).to.equal(true);
            expectInvalid(() => parse('<r v="1"/>', declaration), /`v` must be "NaN"/v, {
                path: '/r/@v',
            });
            const listed = x.element(
                'r',
                x.complex({ attributes: [x.attribute('v', x.list(x.int()), { fixed: '1 2' })] })
            );
            expect(parse('<r v="01 2"/>', listed).attributes.v).to.deep.equal([1, 2]);
            expectInvalid(() => parse('<r v="1 3"/>', listed), /must be "1 2"/v, {
                path: '/r/@v',
            });
            expectInvalid(() => parse('<r v="1"/>', listed), /must be "1 2"/v, { path: '/r/@v' });
            const unionOfList = x.element(
                'r',
                x.complex({
                    attributes: [x.attribute('v', x.union([x.list(x.int())]), { fixed: '1 2' })],
                })
            );
            expect(parse('<r v="01 2"/>', unionOfList).attributes.v).to.deep.equal([1, 2]);
            expectInvalid(() => parse('<r v="1 3"/>', unionOfList), /must be "1 2"/v, {
                path: '/r/@v',
            });
        });

        test('Compares a fixed date as a value, and keeps it as written', () => {
            const declaration = x.element(
                'r',
                x.complex({ attributes: [x.attribute('v', x.date(), { fixed: '2026-11-12Z' })] })
            );
            expect(parse('<r v="2026-11-12+00:00"/>', declaration).attributes.v).to.equal(
                '2026-11-12+00:00'
            );
            expectInvalid(
                () => parse('<r v="2026-11-12"/>', declaration),
                /must be "2026-11-12Z"/v,
                {
                    path: '/r/@v',
                }
            );
            const day = x.element('d', x.list(x.gDay()), { fixed: '---01Z' });
            expect(parse('<d>---01+00:00</d>', day)).to.deep.equal(['---01+00:00']);
        });

        test('Compares a fixed duration as enumerations do, by its months and seconds', () => {
            for (const [declared, written] of [
                ['P1Y', 'P12M'],
                ['PT1M', 'PT60.0S'],
            ] as const) {
                for (const element of [
                    x.element('d', x.duration(), { fixed: declared }),
                    x.element('d', x.duration({ enumeration: [declared] })),
                ]) {
                    expect(parse(`<d>${written}</d>`, element)).to.equal(written);
                }
            }
            // Each pair reaches the same instants from XSD 1.0's four reference dateTimes, or none.
            for (const [declared, written] of [
                ['P400Y', 'P146097D'],
                ['P11M', 'P10M31D'],
                ['P1Y', 'P365D'],
                ['P1M', 'P30D'],
            ] as const) {
                for (const element of [
                    x.element('d', x.duration(), { fixed: declared }),
                    x.element('d', x.duration({ enumeration: [declared] })),
                ]) {
                    expect(() => parse(`<d>${written}</d>`, element)).to.throw(
                        XeneverValidationError
                    );
                }
            }
        });

        test('Compares a fixed union value as its member reads it', () => {
            const either = x.element('e', x.union([x.list(x.int()), x.token()]), {
                fixed: '1 2',
            });
            expect(parse('<e>01 2</e>', either)).to.deep.equal([1, 2]);
            expectInvalid(() => parse('<e>1</e>', either), /must be "1 2"/v, { path: '/e' });
        });

        test('Rejects a union value its member reads in another value space than the fixed value', () => {
            // `1` is an int, `1.0` a float: one number, but values of different primitive types.
            const number = x.union([x.int(), x.float()]);
            const attribute = x.element(
                'e',
                x.complex({ attributes: [x.attribute('v', number, { fixed: '1' })] })
            );
            expect(parse('<e v="01"/>', attribute)).to.deep.equal({ attributes: { v: 1 } });
            expectInvalid(() => parse('<e v="1.0"/>', attribute), /must be "1"/v, {
                path: '/e/@v',
            });
            const element = x.element('e', number, { fixed: '1.0' });
            expect(parse('<e>1e0</e>', element)).to.equal(1);
            expectInvalid(() => parse('<e>1</e>', element), /must be "1.0"/v, { path: '/e' });
        });

        test('Compares a fixed union value and a value in the value spaces of the members reading them', () => {
            // A smaller int member reads `1`, `decimal` reads `1.0`: both in the value space of `decimal`.
            const decimal = x.element('e', x.union([x.int({ maxInclusive: 5 }), x.decimal()]), {
                fixed: '1.0',
            });
            expect(parse('<e>1</e>', decimal)).to.equal(1);
            expectInvalid(() => parse('<e>7</e>', decimal), /must be "1.0"/v, { path: '/e' });
        });

        test('Reads an empty element as its default', () => {
            const count = x.element('n', x.int(), { default: '7' });
            expect(parse('<n/>', count)).to.equal(7);
            expect(parse('<n></n>', count)).to.equal(7);
            expect(parse('<n>2</n>', count)).to.equal(2);
            expectInvalid(() => parse('<n> </n>', count), /int/v, { path: '/n' });
        });

        test('Reads the default of an element with text', () => {
            const price = x.element(
                'price',
                x.complex({ attributes: [x.attribute('c', x.token())], text: x.decimal() }),
                { default: '0' }
            );
            expect(parse('<price c="EUR"/>', price)).to.deep.equal({
                attributes: { c: 'EUR' },
                text: '0',
            });
        });

        test('Reads a default QName against the namespaces of its declaration', () => {
            const declaration = x.element(
                'r',
                x.complex({
                    attributes: [
                        x.attribute('a', x.qname(), {
                            default: 'p:a',
                            namespaces: { p: 'urn:p' },
                        }),
                    ],
                    text: x.list(x.qname()),
                }),
                { default: 'p:b c', namespaces: { p: 'urn:p', '': 'urn:d' } }
            );
            // The document binds `p` to another namespace and has no default one: neither applies.
            expect(parse('<r xmlns:p="urn:other"/>', declaration)).to.deep.equal({
                attributes: { a: { namespace: 'urn:p', localName: 'a' } },
                text: [
                    { namespace: 'urn:p', localName: 'b' },
                    { namespace: 'urn:d', localName: 'c' },
                ],
            });
            // A value the document writes resolves against the document.
            expect(parse('<r xmlns:p="urn:other" a="p:a">c</r>', declaration)).to.deep.equal({
                attributes: { a: { namespace: 'urn:other', localName: 'a' } },
                text: [{ namespace: null, localName: 'c' }],
            });
        });

        test('Compares a fixed QName by namespace name and local name, whatever the prefix', () => {
            const declaration = x.element(
                'r',
                x.complex({
                    attributes: [
                        x.attribute('a', x.qname(), { fixed: 'p:a', namespaces: { p: 'urn:p' } }),
                    ],
                    text: x.qname(),
                }),
                { fixed: 'b', namespaces: { '': 'urn:p' } }
            );
            expect(parse('<r xmlns:q="urn:p" a="q:a">q:b</r>', declaration)).to.deep.equal({
                attributes: { a: { namespace: 'urn:p', localName: 'a' } },
                text: { namespace: 'urn:p', localName: 'b' },
            });
            expect(parse('<r/>', declaration)).to.deep.equal({
                attributes: { a: { namespace: 'urn:p', localName: 'a' } },
                text: { namespace: 'urn:p', localName: 'b' },
            });
            expectInvalid(
                () => parse('<r xmlns:p="urn:other" a="p:a"/>', declaration),
                /^Attribute `a` must be "p:a"/v,
                { path: '/r/@a' }
            );
            expectInvalid(
                () => parse('<r xmlns:q="urn:p" a="q:other"/>', declaration),
                /^Attribute `a` must be "p:a"/v,
                { path: '/r/@a' }
            );
            expectInvalid(() => parse('<r>b</r>', declaration), /^Element `r` must be "b"/v, {
                path: '/r',
            });
        });

        test('Compares a fixed union value of a QName and another member', () => {
            const either = x.element('e', x.union([x.qname(), x.int()]), { fixed: '1' });
            expect(parse('<e>01</e>', either)).to.equal(1);
            expectInvalid(() => parse('<e>a</e>', either), /must be "1"/v, { path: '/e' });
            const name = x.element('e', x.union([x.qname(), x.int()]), { fixed: 'a' });
            expectInvalid(() => parse('<e>1</e>', name), /must be "a"/v, { path: '/e' });
        });

        test('Reads an empty element as its fixed value, and compares a present one', () => {
            const version = x.element('v', x.decimal(), { fixed: '1.0' });
            expect(parse('<v/>', version)).to.equal('1');
            expect(parse('<v>1.00</v>', version)).to.equal('1');
            expectInvalid(() => parse('<v>2</v>', version), /`v` must be "1.0"/v, { path: '/v' });
        });

        suite('Of an element with mixed content', () => {
            const mixed = x.complex({
                mixed: true,
                content: x.choice([x.element('b', x.string())], {
                    minOccurs: 0,
                    maxOccurs: 'unbounded',
                }),
            });

            test('Reads an empty element as one text holding its default', () => {
                const note = x.element('note', mixed, { default: 'none' });
                expect(parse('<note/>', note)).to.deep.equal({
                    attributes: {},
                    children: [{ name: '#text', value: 'none' }],
                });
                expect(parse('<note><!-- empty --></note>', note).children).to.deep.equal([
                    { name: '#text', value: 'none' },
                ]);
                expect(parse('<note> </note>', note).children).to.deep.equal([
                    { name: '#text', value: ' ' },
                ]);
                expect(parse('<note>a<b>c</b></note>', note).children).to.deep.equal([
                    { name: '#text', value: 'a' },
                    { name: 'b', value: 'c' },
                ]);
                expect(
                    parse('<note/>', x.element('note', mixed, { default: '' })).children
                ).to.deep.equal([]);
            });

            test('Compares a fixed value as written, with no child elements', () => {
                const note = x.element('note', mixed, { fixed: ' 1 ' });
                expect(parse('<note/>', note).children).to.deep.equal([
                    { name: '#text', value: ' 1 ' },
                ]);
                expect(parse('<note> 1 </note>', note).children).to.deep.equal([
                    { name: '#text', value: ' 1 ' },
                ]);
                expect(parse('<note> <![CDATA[1]]> </note>', note).children).to.deep.equal([
                    { name: '#text', value: ' 1 ' },
                ]);
                expectInvalid(
                    () => parse('<note>1</note>', note),
                    /^Element `note` must be " 1 "/v,
                    {
                        path: '/note',
                    }
                );
                expectInvalid(
                    () => parse('<note> 1 <b/></note>', note),
                    /^Element `b` is not allowed: `note` has a fixed value/v,
                    { path: '/note/b' }
                );
                expect(
                    parse('<note/>', x.element('note', mixed, { fixed: '' })).children
                ).to.deep.equal([]);
                expectInvalid(
                    () => parse('<note> </note>', x.element('note', mixed, { fixed: '' })),
                    /^Element `note` must be ""/v,
                    { path: '/note' }
                );
            });
        });
    });
});
