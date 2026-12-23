import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import {
    parse,
    x,
    XeneverInvalidSchemaError,
    XeneverValidationError,
    XeneverXmlError,
} from 'xenever';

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

const item = x.element(
    'item',
    x.complex({
        attributes: [
            x.attribute('sku', x.token(), { use: 'required' }),
            x.attribute('qty', x.int()),
        ],
        content: x.sequence([
            x.element('price', x.decimal()),
            x.element('note', x.string(), { minOccurs: 0 }),
        ]),
    }),
    { maxOccurs: 'unbounded' }
);
const order = x.element(
    'order',
    x.complex({ content: x.sequence([x.element('id', x.token()), item]) })
);

suite('parse', () => {
    suite('Values', () => {
        test('Reads an empty element of a string type as the empty string', () => {
            expect(parse('<s/>', x.element('s', x.string()))).to.equal('');
        });

        test('Reads a simple-typed root as its value', () => {
            expect(parse('<price> 01.50 </price>', x.element('price', x.decimal()))).to.equal(
                '1.5'
            );
        });

        test('Reads attributes and children in declaration order', () => {
            const value = parse(
                '<order><id>A1</id><item qty="2" sku="x"><price>3</price><note>n</note></item></order>',
                order
            );
            expect(value).to.deep.equal({
                attributes: {},
                children: {
                    id: 'A1',
                    item: [
                        { attributes: { sku: 'x', qty: 2 }, children: { price: '3', note: 'n' } },
                    ],
                },
            });
            expect(Object.keys(value.children.item[0]!.attributes)).to.deep.equal(['sku', 'qty']);
        });

        test('Leaves out absent optional attributes and children', () => {
            expect(
                parse('<order><id>A1</id><item sku="x"><price>3</price></item></order>', order)
            ).to.deep.equal({
                attributes: {},
                children: {
                    id: 'A1',
                    item: [{ attributes: { sku: 'x' }, children: { price: '3' } }],
                },
            });
        });

        test('Ignores whitespace between elements, comments and processing instructions', () => {
            expect(
                parse(
                    '<order>\n  <id>A1</id><!-- c -->\n  <?pi x?><item sku="x"><price>3</price></item>\n</order>',
                    order
                ).children.id
            ).to.equal('A1');
        });

        test('Reads text content with attributes', () => {
            const amount = x.element(
                'amount',
                x.complex({ attributes: [x.attribute('currency', x.token())], text: x.decimal() })
            );
            expect(parse('<amount currency="EUR">2.50<!-- c --></amount>', amount)).to.deep.equal({
                attributes: { currency: 'EUR' },
                text: '2.5',
            });
        });

        test('Reads an empty complex type', () => {
            expect(parse('<empty/>', x.element('empty', x.complex()))).to.deep.equal({
                attributes: {},
            });
        });

        test('Groups a repeated element into an array', () => {
            const list = x.element(
                'list',
                x.complex({
                    content: x.sequence([x.element('n', x.int(), { minOccurs: 0, maxOccurs: 3 })]),
                })
            );
            expect(parse('<list><n>1</n><n>2</n></list>', list).children).to.deep.equal({
                n: [1, 2],
            });
            expect(parse('<list><n>1</n></list>', list).children).to.deep.equal({ n: [1] });
            expect(parse('<list/>', list).children).to.deep.equal({});
        });

        test('Merges an element declared twice into one array', () => {
            const pair = x.element(
                'pair',
                x.complex({
                    content: x.sequence([
                        x.element('a', x.int()),
                        x.element('b', x.int()),
                        x.element('a', x.int()),
                    ]),
                })
            );
            expect(parse('<pair><a>1</a><b>2</b><a>3</a></pair>', pair).children).to.deep.equal({
                a: [1, 3],
                b: 2,
            });
        });

        test('Reads one branch of a choice', () => {
            const shape = x.element(
                'shape',
                x.complex({
                    content: x.choice([
                        x.element('circle', x.double()),
                        x.sequence([
                            x.element('width', x.double()),
                            x.element('height', x.double()),
                        ]),
                    ]),
                })
            );
            expect(parse('<shape><circle>1</circle></shape>', shape).children).to.deep.equal({
                circle: 1,
            });
            expect(
                parse('<shape><width>1</width><height>2</height></shape>', shape).children
            ).to.deep.equal({
                width: 1,
                height: 2,
            });
        });

        test('Reads a choice in a choice', () => {
            const pick = x.element(
                'pick',
                x.complex({
                    content: x.choice([
                        x.choice([x.element('a', x.int()), x.element('b', x.int())]),
                        x.element('c', x.int()),
                    ]),
                })
            );
            expect(parse('<pick><b>1</b></pick>', pick).children).to.deep.equal({ b: 1 });
        });

        test('Reads an element in two branches of a choice as one value', () => {
            const pick = x.element(
                'pick',
                x.complex({
                    content: x.choice([
                        x.sequence([x.element('a', x.int()), x.element('b', x.int())]),
                        x.sequence([x.element('a', x.int()), x.element('c', x.int())]),
                    ]),
                })
            );
            expect(parse('<pick><a>1</a><c>2</c></pick>', pick).children).to.deep.equal({
                a: 1,
                c: 2,
            });
        });

        test('Reads an element in a repeated group as an array', () => {
            const pairs = x.element(
                'pairs',
                x.complex({
                    content: x.sequence([x.element('a', x.int()), x.element('b', x.int())], {
                        maxOccurs: 2,
                    }),
                })
            );
            expect(parse('<pairs><a>1</a><b>2</b></pairs>', pairs).children).to.deep.equal({
                a: [1],
                b: [2],
            });
        });

        test('Reads many children of nested repeated groups in time linear in the children', () => {
            // Each `a` may end one occurrence of either group and start another, so without merging the
            // branches that differ only in their counters the model would grow with every child.
            const nested = x.element(
                'nested',
                x.complex({
                    content: x.choice(
                        [
                            x.sequence([x.element('a', x.int(), { maxOccurs: 'unbounded' })], {
                                maxOccurs: 100_000_000,
                            }),
                            x.element('b', x.int()),
                        ],
                        { maxOccurs: 100_000 }
                    ),
                })
            );
            const children = '<a>1</a>'.repeat(5000);
            expect(
                parse(`<nested>${children}<b>2</b>${children}</nested>`, nested).children
            ).to.deep.equal({
                a: Array.from({ length: 10_000 }, () => 1),
                b: [2],
            });
        });

        test('Reads an element that a choice allows once or in a counted group', () => {
            const either = x.element(
                'either',
                x.complex({
                    content: x.choice([
                        x.element('a', x.int()),
                        x.sequence([x.element('a', x.int())], { minOccurs: 2, maxOccurs: 3 }),
                        x.sequence([x.element('a', x.int()), x.element('b', x.int())]),
                        x.sequence([
                            x.element('a', x.int()),
                            x.element('b', x.int(), { maxOccurs: 2 }),
                        ]),
                    ]),
                })
            );
            expect(parse('<either><a>1</a></either>', either).children).to.deep.equal({ a: [1] });
            expect(parse('<either><a>1</a><a>2</a></either>', either).children).to.deep.equal({
                a: [1, 2],
            });
            expect(
                parse('<either><a>1</a><b>2</b><b>3</b></either>', either).children
            ).to.deep.equal({
                a: [1],
                b: [2, 3],
            });
        });

        test('Skips an optional first element', () => {
            const pair = x.element(
                'pair',
                x.complex({
                    content: x.sequence([
                        x.element('a', x.int(), { minOccurs: 0 }),
                        x.element('b', x.int()),
                    ]),
                })
            );
            expect(parse('<pair><b>2</b></pair>', pair).children).to.deep.equal({ b: 2 });
        });

        test('Reads an optional empty choice', () => {
            const none = x.element('none', x.complex({ content: x.choice([], { minOccurs: 0 }) }));
            expect(parse('<none/>', none).children).to.deep.equal({});
        });

        test('Reads a complex type shared by two elements', () => {
            const shared = x.complex({ attributes: [x.attribute('id', x.int())] });
            const pair = x.element(
                'pair',
                x.complex({ content: x.sequence([x.element('a', shared), x.element('b', shared)]) })
            );
            expect(parse('<pair><a id="1"/><b/></pair>', pair).children).to.deep.equal({
                a: { attributes: { id: 1 } },
                b: { attributes: {} },
            });
        });

        test('Reads an all group in any order', () => {
            const project = x.element(
                'project',
                x.complex({
                    content: x.all([
                        x.element('name', x.token()),
                        x.element('url', x.anyUri(), { minOccurs: 0 }),
                    ]),
                })
            );
            expect(
                parse('<project><url>u</url><name>n</name></project>', project).children
            ).to.deep.equal({
                name: 'n',
                url: 'u',
            });
        });

        test('Reads an optional all group', () => {
            const project = x.element(
                'project',
                x.complex({ content: x.all([x.element('name', x.token())], { minOccurs: 0 }) })
            );
            expect(parse('<project/>', project).children).to.deep.equal({});
        });

        test('Reads recursion through a lazy reference', () => {
            interface Tree {
                attributes: x.NoProperties;
                children: { tree?: Tree[] };
            }
            const tree = x.element(
                'tree',
                x.complex({
                    content: x.sequence([
                        x.lazy((): x.ElementOf<'tree', Tree> => tree, {
                            minOccurs: 0,
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            expect(parse('<tree><tree><tree/></tree><tree/></tree>', tree)).to.deep.equal({
                attributes: {},
                children: {
                    tree: [
                        { attributes: {}, children: { tree: [{ attributes: {}, children: {} }] } },
                        { attributes: {}, children: {} },
                    ],
                },
            });
        });

        test('Reads recursion through a type shared by two elements', () => {
            interface Branch {
                attributes: x.NoProperties;
                children: { branch?: Branch[] };
            }
            const branch = x.element(
                'branch',
                x.complex({
                    content: x.sequence([
                        x.lazy((): x.ElementOf<'branch', Branch> => branch, {
                            minOccurs: 0,
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            const trunk = x.element('trunk', branch.type);
            expect(parse('<trunk><branch><branch/></branch></trunk>', trunk)).to.deep.equal({
                attributes: {},
                children: {
                    branch: [
                        {
                            attributes: {},
                            children: { branch: [{ attributes: {}, children: {} }] },
                        },
                    ],
                },
            });
        });

        test('Reads recursion through a getter that builds a new declaration each call', () => {
            interface Node {
                attributes: x.NoProperties;
                children: { node?: Node[] };
            }
            const node = x.complex({
                content: x.sequence([
                    x.lazy((): x.ElementOf<'node', Node> => x.element('node', node), {
                        minOccurs: 0,
                        maxOccurs: 'unbounded',
                    }),
                ]),
            });
            expect(parse('<node><node/></node>', x.element('node', node))).to.deep.equal({
                attributes: {},
                children: { node: [{ attributes: {}, children: {} }] },
            });
        });

        test('Accepts an as const literal', () => {
            const literal = {
                kind: 'element',
                name: 'n',
                type: { kind: 'int' },
            } as const satisfies x.Element;
            expect(parse('<n>4</n>', literal)).to.equal(4);
        });

        test('Ignores the minOccurs and maxOccurs of the root', () => {
            expect(
                parse('<n>4</n>', x.element('n', x.int(), { minOccurs: 0, maxOccurs: 5 }))
            ).to.equal(4);
        });
    });

    suite('Namespaces', () => {
        const ns = 'urn:example';
        const book = x.element(
            'book',
            x.complex({
                attributes: [
                    x.attribute('id', x.token()),
                    x.attribute('id', x.token(), { namespace: ns, key: 'nsId' }),
                ],
                content: x.sequence([
                    x.element('title', x.string(), { namespace: ns }),
                    x.element('title', x.string(), { key: 'plainTitle' }),
                ]),
            }),
            { namespace: ns }
        );

        test('Matches names by namespace, whatever the prefix', () => {
            const expected = {
                attributes: { id: '1', nsId: '2' },
                children: { title: 'a', plainTitle: 'b' },
            };
            expect(
                parse(
                    `<book xmlns="${ns}" id="1" xmlns:e="${ns}" e:id="2"><title>a</title><title xmlns="">b</title></book>`,
                    book
                )
            ).to.deep.equal(expected);
            expect(
                parse(
                    `<p:book xmlns:p="${ns}" id="1" p:id="2"><p:title>a</p:title><title>b</title></p:book>`,
                    book
                )
            ).to.deep.equal(expected);
        });

        test('Rejects a root in the wrong namespace', () => {
            expectInvalid(
                () => parse('<book/>', book),
                /Expected the root element `book` in `urn:example`, not `book`/v,
                {
                    path: '/book',
                    line: 1,
                    column: 1,
                }
            );
        });

        test('Resolves QName values against the namespaces in scope', () => {
            const ref = x.element(
                'ref',
                x.complex({ attributes: [x.attribute('to', x.qname())], text: x.qname() }),
                { namespace: ns }
            );
            expect(parse(`<ref xmlns="${ns}" xmlns:p="urn:p" to="p:a">b</ref>`, ref)).to.deep.equal(
                {
                    attributes: { to: { namespace: 'urn:p', localName: 'a' } },
                    text: { namespace: ns, localName: 'b' },
                }
            );
        });
    });

    suite('Property names', () => {
        test('Keeps a declared attribute named __proto__ as a property of its own', () => {
            const element = x.element(
                'e',
                x.complex({ attributes: [x.attribute('__proto__', x.string())] })
            );
            const { attributes } = parse('<e __proto__="a"/>', element);
            expect(Object.entries(attributes)).to.deep.equal([['__proto__', 'a']]);
            expect(Object.getPrototypeOf(attributes)).to.equal(Object.prototype);
        });

        test('Keeps a declared element named __proto__ as a property of its own', () => {
            const element = x.element(
                'e',
                x.complex({
                    content: x.sequence([
                        x.element(
                            '__proto__',
                            x.complex({ attributes: [x.attribute('isAdmin', x.boolean())] })
                        ),
                    ]),
                })
            );
            const { children } = parse('<e><__proto__ isAdmin="true"/></e>', element);
            expect(Object.entries(children)).to.deep.equal([
                ['__proto__', { attributes: { isAdmin: true } }],
            ]);
            expect(children).to.not.have.property('attributes');
        });
    });

    suite('Wildcard namespaces', () => {
        test('Gives each element the namespaces in scope, the same object where they are the same', () => {
            const element = x.element(
                'e',
                x.complex({
                    content: x.sequence([
                        x.any({ processContents: 'skip', maxOccurs: 'unbounded' }),
                    ]),
                })
            );
            const { children } = parse(
                '<e xmlns:p="urn:p"><a/><b/><c xmlns:q="urn:q"/></e>',
                element
            );
            const [a, b, c] = children['#any'];
            expect(a!.inScopeNamespaces).to.equal(b!.inScopeNamespaces);
            expect(Object.isFrozen(a!.inScopeNamespaces)).to.equal(true);
            // Its getter is enumerable, so a copy has it.
            expect({ ...c }.inScopeNamespaces).to.deep.equal({
                xml: 'http://www.w3.org/XML/1998/namespace',
                p: 'urn:p',
                q: 'urn:q',
            });
        });
    });

    suite('Document errors', () => {
        test('Rejects XML that is not a string', () => {
            expect(() => parse(Buffer.from('<s/>') as never, x.element('s', x.string()))).to.throw(
                TypeError,
                /^The XML to parse must be a string/v
            );
        });

        test('Quotes only the start of a long value', () => {
            const text = 'a'.repeat(1000);
            expect(() => parse(`<n>${text}</n>`, x.element('n', x.int()))).to.throw(
                XeneverValidationError,
                `"${'a'.repeat(100)}"... (1000 characters) is not a valid int (at /n, line 1, column 1)`
            );
        });

        test('Rejects a root with another name', () => {
            expectInvalid(
                () => parse('<other/>', order),
                /Expected the root element `order`, not `other`/v,
                {
                    path: '/other',
                }
            );
        });

        test('Rejects XML that is not well-formed', () => {
            expect(() => parse('<order>', order)).to.throw(XeneverXmlError);
        });

        test('Rejects an undeclared attribute', () => {
            expectInvalid(
                () =>
                    parse(
                        '<order a="1"><id>A</id><item sku="x"><price>1</price></item></order>',
                        order
                    ),
                /Attribute `a` is not declared on `order`/v,
                { path: '/order/@a', line: 1, column: 8, offset: 7 }
            );
        });

        test('Rejects an attribute on a simple-typed element', () => {
            expectInvalid(
                () => parse('<n a="1">1</n>', x.element('n', x.int())),
                /Attribute `a` is not declared/v,
                {
                    path: '/n/@a',
                }
            );
        });

        test('Rejects a missing required attribute', () => {
            expectInvalid(
                () => parse('<order><id>A</id><item><price>1</price></item></order>', order),
                /Element `item` is missing attribute `sku`/v,
                { path: '/order/item', column: 18 }
            );
        });

        test('Rejects a missing required attribute that has a fixed value', () => {
            const fixed = x.element(
                'n',
                x.complex({
                    attributes: [x.attribute('a', x.int(), { use: 'required', fixed: '1' })],
                })
            );
            expectInvalid(() => parse('<n/>', fixed), /Element `n` is missing attribute `a`/v, {
                path: '/n',
            });
            expect(parse('<n a="1"/>', fixed)).to.deep.equal({ attributes: { a: 1 } });
        });

        test('Rejects an invalid attribute value', () => {
            expectInvalid(
                () =>
                    parse(
                        '<order><id>A</id><item sku="x" qty="many"><price>1</price></item></order>',
                        order
                    ),
                /"many" is not a valid int/v,
                { path: '/order/item/@qty' }
            );
        });

        test('Rejects an invalid element value', () => {
            expectInvalid(
                () =>
                    parse(
                        '<order><id>A</id><item sku="x"><price>one</price></item></order>',
                        order
                    ),
                /"one" is not a valid decimal/v,
                { path: '/order/item/price' }
            );
        });

        test('Rejects an unexpected element, naming what was expected', () => {
            expectInvalid(
                () =>
                    parse(
                        '<order><id>A</id><item sku="x"><price>1</price></item><other/></order>',
                        order
                    ),
                /Element `other` is not expected here; expected `item` or the end of `order`/v,
                { path: '/order/other' }
            );
        });

        test('Rejects an element out of order', () => {
            expectInvalid(
                () => parse('<order><item sku="x"><price>1</price></item></order>', order),
                /Element `item` is not expected here; expected `id` \(/v,
                { path: '/order/item' }
            );
        });

        test('Rejects a child of a type with no expected children left', () => {
            const one = x.element(
                'one',
                x.complex({ content: x.sequence([x.element('a', x.int())]) })
            );
            expectInvalid(
                () => parse('<one><a>1</a><a>2</a></one>', one),
                /not expected here; expected the end of `one`/v,
                {
                    path: '/one/a[2]',
                }
            );
        });

        test('Rejects a child where nothing can follow', () => {
            const none = x.element('none', x.complex({ content: x.choice([]) }));
            expectInvalid(
                () => parse('<none><a/></none>', none),
                /Element `a` is not expected here \(/v,
                {
                    path: '/none/a',
                }
            );
        });

        test('Rejects an element no branch of a choice expects', () => {
            const pick = x.element(
                'pick',
                x.complex({ content: x.choice([x.element('a', x.int()), x.element('b', x.int())]) })
            );
            expectInvalid(
                () => parse('<pick><c/></pick>', pick),
                /Element `c` is not expected here; expected `a` or `b` \(/v,
                {
                    path: '/pick/c',
                }
            );
        });

        test('Rejects more elements than maxOccurs', () => {
            const list = x.element(
                'list',
                x.complex({ content: x.sequence([x.element('n', x.int(), { maxOccurs: 2 })]) })
            );
            expectInvalid(
                () => parse('<list><n>1</n><n>2</n><n>3</n></list>', list),
                /not expected here/v,
                {
                    path: '/list/n[3]',
                }
            );
        });

        test('Rejects a missing element', () => {
            expectInvalid(
                () => parse('<order><id>A</id></order>', order),
                /Element `order` is missing `item`/v,
                {
                    path: '/order',
                }
            );
        });

        test('Rejects a repeated element of an all group', () => {
            const project = x.element(
                'project',
                x.complex({ content: x.all([x.element('name', x.token())]) })
            );
            expectInvalid(
                () => parse('<project><name>a</name><name>b</name></project>', project),
                /Element `name` is not expected here; expected the end of `project`/v,
                { path: '/project/name[2]' }
            );
        });

        test('Rejects a missing element of an all group', () => {
            const project = x.element(
                'project',
                x.complex({
                    content: x.all([x.element('name', x.token()), x.element('url', x.token())]),
                })
            );
            expectInvalid(
                () => parse('<project><url>u</url></project>', project),
                /`project` is missing `name`/v,
                {
                    path: '/project',
                }
            );
        });

        test('Rejects text in element-only content', () => {
            expectInvalid(
                () => parse('<order>\n  text<id>A</id></order>', order),
                /Text is not allowed in `order`, which has element-only content/v,
                { path: '/order', line: 1, column: 8 }
            );
        });

        test('Rejects a child element of a simple-typed element', () => {
            expectInvalid(
                () => parse('<n><m/></n>', x.element('n', x.string())),
                /Element `m` is not allowed/v,
                {
                    path: '/n/m',
                }
            );
        });

        test('Rejects whitespace in an empty complex type', () => {
            expectInvalid(
                () => parse('<empty> </empty>', x.element('empty', x.complex())),
                /`empty` must be empty/v,
                {
                    path: '/empty',
                    column: 8,
                }
            );
        });

        test('Rejects a child element in an empty complex type', () => {
            expectInvalid(
                () => parse('<empty><a/></empty>', x.element('empty', x.complex())),
                /must be empty/v,
                {
                    path: '/empty/a',
                }
            );
        });

        test('Rejects an undeclared QName prefix', () => {
            expectInvalid(
                () => parse('<q>p:a</q>', x.element('q', x.qname())),
                /The prefix of QName "p:a" is not declared/v,
                {
                    path: '/q',
                }
            );
        });
    });

    suite('IDs', () => {
        const node = x.element(
            'node',
            x.complex({
                attributes: [
                    x.attribute('id', x.id()),
                    x.attribute('alias', x.id({ pattern: '[a-z]+' })),
                    x.attribute('ref', x.idref()),
                    x.attribute('refs', x.list(x.idref())),
                    x.attribute('either', x.union([x.int(), x.idref()])),
                ],
                content: x.sequence([
                    x.element('key', x.id(), { minOccurs: 0 }),
                    x.lazy((): x.ElementOf<'node', unknown> => node, {
                        minOccurs: 0,
                        maxOccurs: 'unbounded',
                    }),
                ]),
            })
        );

        test('Accepts unique IDs, and IDREFs that name them, before or after', () => {
            expect(() =>
                parse(
                    '<node ref="b" refs="a b"><key>a</key><node id="b" ref="a" either="b"/><node either="5"/></node>',
                    node
                )
            ).not.to.throw();
        });

        test('Rejects an ID of two elements, at the second', () => {
            expectInvalid(
                () => parse('<node id="a"><node><key>a</key></node></node>', node),
                /ID "a" is already the ID of `\/node`/v,
                { path: '/node/node/key' }
            );
            expectInvalid(
                () => parse('<node><node alias="a"/><node id="a"/></node>', node),
                /already the ID of `\/node\/node\[1\]`/v,
                { path: '/node/node[2]/@id' }
            );
        });

        test('Allows one element its ID twice', () => {
            expect(() => parse('<node id="a" alias="a"/>', node)).not.to.throw();
        });

        test('Rejects an IDREF that names no ID, at the first in document order', () => {
            expectInvalid(
                () => parse('<node><node ref="x"/><node refs="a y"/></node>', node),
                /IDREF "x" is not the ID of any element in the document/v,
                { path: '/node/node[1]/@ref' }
            );
            expectInvalid(() => parse('<node refs="a b" id="a"/>', node), /IDREF "b"/v, {
                path: '/node/@refs',
            });
            expectInvalid(() => parse('<node either="z"/>', node), /IDREF "z"/v, {
                path: '/node/@either',
            });
        });

        test('Counts IDs and IDREFs of validated wildcard content only', () => {
            const wrapped = (wildcard: x.Any) =>
                x.element(
                    'r',
                    x.complex({
                        attributes: [x.attribute('ref', x.idref())],
                        content: x.sequence([wildcard]),
                    })
                );
            const lax = wrapped(x.any({ processContents: 'lax', declarations: () => [node] }));
            expect(() => parse('<r ref="a"><node id="a"/></r>', lax)).not.to.throw();
            expectInvalid(
                () =>
                    parse(
                        '<r ref="a"><node id="a"/></r>',
                        wrapped(x.any({ processContents: 'skip' }))
                    ),
                /IDREF "a"/v,
                {
                    path: '/r/@ref',
                }
            );
        });

        test('Checks a default IDREF', () => {
            const defaulted = x.element(
                'r',
                x.complex({
                    attributes: [x.attribute('ref', x.idref(), { default: 'a' })],
                    content: x.sequence([x.element('key', x.id(), { minOccurs: 0 })]),
                })
            );
            expect(parse('<r><key>a</key></r>', defaulted).attributes).to.deep.equal({ ref: 'a' });
            expectInvalid(() => parse('<r/>', defaulted), /IDREF "a"/v, { path: '/r' });
        });

        test('Returns an unresolved IDREF as a Standard Schema issue', async () => {
            const standard = x.element(
                'r',
                x.complex({ attributes: [x.attribute('ref', x.idref())] })
            );
            const result = await standard['~standard'].validate('<r ref="a"/>');
            expect(result)
                .to.have.nested.property('issues[0].path')
                .that.deep.equals(['r', '@ref']);
        });
    });

    suite('xsi attributes', () => {
        const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

        test('Allows schema location hints anywhere', () => {
            expect(
                parse(
                    `<n ${xsi} xsi:schemaLocation="urn:a a.xsd" xsi:noNamespaceSchemaLocation="n.xsd">1</n>`,
                    x.element('n', x.int())
                )
            ).to.equal(1);
        });

        test('Rejects xsi:nil on an element that is not nillable', () => {
            expectInvalid(
                () => parse(`<n ${xsi} xsi:nil="false">1</n>`, x.element('n', x.int())),
                /not nillable/v,
                {
                    path: '/n/@xsi:nil',
                }
            );
        });

        test('Reads attributes in no namespace named as xsi attributes', () => {
            const element = x.element(
                'n',
                x.complex({
                    attributes: [
                        x.attribute('type', x.int()),
                        x.attribute('nil', x.int()),
                        x.attribute('schemaLocation', x.string()),
                    ],
                })
            );
            expect(parse('<n type="1" nil="2" schemaLocation="s"/>', element)).to.deep.equal({
                attributes: { type: 1, nil: 2, schemaLocation: 's' },
            });
        });

        test('Rejects other xsi attributes as undeclared', () => {
            expectInvalid(
                () => parse(`<n ${xsi} xsi:other="x">1</n>`, x.element('n', x.int())),
                /not declared/v,
                {
                    path: '/n/@xsi:other',
                }
            );
        });
    });

    suite('xsi:type on an element of a simple type', () => {
        const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
        const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
        const small = x.named('Small', x.int({ maxInclusive: 5 }), { namespace: 'urn:t' });

        test('Accepts the declared type by name, built-in or named', () => {
            expect(
                parse(`<n ${xsi} ${xs} xsi:type="xs:int">1</n>`, x.element('n', x.int()))
            ).to.equal(1);
            expect(
                parse(`<n ${xsi} xmlns:t="urn:t" xsi:type="t:Small">1</n>`, x.element('n', small))
            ).to.equal(1);
        });

        test('Validates as a built-in type derived from the declared one, reading as the declared one', () => {
            const decimal = x.element('n', x.decimal());
            expect(parse(`<n ${xsi} ${xs} xsi:type="xs:int">01</n>`, decimal)).to.equal('1');
            expect(
                parse(`<n ${xsi} ${xs} xsi:type="xs:integer">99999999999999999999</n>`, decimal)
            ).to.equal('99999999999999999999');
            expectInvalid(
                () => parse(`<n ${xsi} ${xs} xsi:type="xs:int">1.5</n>`, decimal),
                /"1.5" is not a valid int/v,
                { path: '/n' }
            );
        });

        test('Accepts every built-in type derived from the declared one', () => {
            for (const [declared, derived, text] of [
                [x.token(), 'language', 'en'],
                [x.token(), 'NMTOKEN', 'a'],
                [x.ncName(), 'ENTITY', 'a'],
                [x.integer(), 'nonPositiveInteger', '-1'],
                [x.nonPositiveInteger(), 'negativeInteger', '-1'],
                [x.short(), 'byte', '1'],
                [x.integer(), 'nonNegativeInteger', '1'],
                [x.nonNegativeInteger(), 'unsignedLong', '1'],
                [x.unsignedLong(), 'unsignedInt', '1'],
                [x.unsignedInt(), 'unsignedShort', '1'],
                [x.unsignedShort(), 'unsignedByte', '1'],
                [x.nonNegativeInteger(), 'positiveInteger', '1'],
            ] as const) {
                expect(
                    () =>
                        parse(
                            `<n ${xsi} ${xs} xsi:type="xs:${derived}">${text}</n>`,
                            x.element('n', declared)
                        ),
                    derived
                ).not.to.throw();
            }
            const ids = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.element('i', x.id()), x.element('n', x.ncName())]),
                })
            );
            expect(() =>
                parse(`<r ${xsi} ${xs}><i>a</i><n xsi:type="xs:IDREF">a</n></r>`, ids)
            ).not.to.throw();
        });

        test('Rejects xs:list or xs:union for an anonymous list or union', () => {
            for (const [type, name] of [
                [x.list(x.int()), 'list'],
                [x.union([x.int()]), 'union'],
            ] as const) {
                expectInvalid(
                    () =>
                        parse(`<n ${xsi} ${xs} xsi:type="xs:${name}">1</n>`, x.element('n', type)),
                    /which is not a type `n` may have/v,
                    { path: '/n/@xsi:type' }
                );
            }
        });

        test('Rejects a built-in type name in another namespace', () => {
            expectInvalid(
                () =>
                    parse(
                        `<n ${xsi} xmlns:o="urn:o" xsi:type="o:int">1</n>`,
                        x.element('n', x.decimal())
                    ),
                /which is not a type `n` may have/v,
                { path: '/n/@xsi:type' }
            );
        });

        test('Compares a fixed value as the built-in type selected reads it', () => {
            const decimal = x.element('n', x.decimal(), { fixed: '1' });
            expect(parse(`<n ${xsi} ${xs} xsi:type="xs:int">01</n>`, decimal)).to.equal('1');
            expectInvalid(
                () => parse(`<n ${xsi} ${xs} xsi:type="xs:int">2</n>`, decimal),
                /^Element `n` must be "1"/v,
                { path: '/n' }
            );
        });

        test('Reads a nil element as null whatever type is selected', () => {
            const decimal = x.element('n', x.decimal(), { nillable: true });
            expect(parse(`<n ${xsi} ${xs} xsi:type="xs:int" xsi:nil="true"/>`, decimal)).to.equal(
                null
            );
        });

        test('Validates as one of its types', () => {
            const element = x.element('n', x.int(), { types: () => [small] });
            expect(parse(`<n ${xsi} xmlns:t="urn:t" xsi:type="t:Small">3</n>`, element)).to.equal(
                3
            );
            expectInvalid(
                () => parse(`<n ${xsi} xmlns:t="urn:t" xsi:type="t:Small">7</n>`, element),
                /maxInclusive/v,
                { path: '/n' }
            );
        });

        test('Validates as a complex type with text, reading the text as the declared type', () => {
            const measure = x.complex({
                name: 'Measure',
                attributes: [x.attribute('unit', x.token({ enumeration: ['cm', 'in'] }))],
                text: x.int(),
            });
            const element = x.element('n', x.int(), { types: () => [measure] });
            expect(parse(`<n ${xsi} xsi:type="Measure" unit="cm">3</n>`, element)).to.equal(3);
            expectInvalid(
                () => parse(`<n ${xsi} xsi:type="Measure" unit="mm">3</n>`, element),
                /not one of the enumerated values/v,
                { path: '/n/@unit' }
            );
            expectInvalid(() => parse(`<n unit="cm">3</n>`, element), /not declared/v, {
                path: '/n/@unit',
            });
        });

        test('Accepts a type derived from a member of a union', () => {
            const element = x.element('n', x.union([x.int(), x.date()]), { types: () => [small] });
            expect(parse(`<n ${xsi} ${xs} xsi:type="xs:short">3</n>`, element)).to.equal(3);
            expect(parse(`<n ${xsi} xmlns:t="urn:t" xsi:type="t:Small">3</n>`, element)).to.equal(
                3
            );
        });

        test('Rejects a type the element may not have', () => {
            for (const [document, element] of [
                [`<n ${xsi} xsi:type="x">1</n>`, x.element('n', x.int())],
                [`<n ${xsi} ${xs} xsi:type="xs:decimal">1</n>`, x.element('n', x.int())],
                [
                    `<n ${xsi} ${xs} xsi:type="xs:short">1</n>`,
                    x.element('n', x.int({ minInclusive: 0 })),
                ],
                [
                    `<n ${xsi} ${xs} xsi:type="xs:short">1</n>`,
                    x.element('n', x.int(), { blockBuiltins: true }),
                ],
                [`<n ${xsi} ${xs} xsi:type="xs:int">1</n>`, x.element('n', x.int({}))],
                [`<n ${xsi} ${xs} xsi:type="xs:integer">1</n>`, x.element('n', x.integer({}))],
                [`<n ${xsi} xmlns:t="urn:t" xsi:type="t:Small">1</n>`, x.element('n', x.int())],
            ] as const) {
                expectInvalid(() => parse(document, element), /which is not a type `n` may have/v, {
                    path: '/n/@xsi:type',
                });
            }
        });

        test('Names a big integer type given only bigint, but not one given empty facets', () => {
            expect(x.integer({})).to.deep.equal({ kind: 'integer', facets: {} });
            expect(x.long({ bigint: true })).to.deep.equal({ kind: 'long', bigint: true });
            expect(x.long({ bigint: false })).to.deep.equal({ kind: 'long' });
            for (const type of [x.long({ bigint: true }), x.long({ bigint: false })]) {
                expect(() =>
                    parse(`<n ${xsi} ${xs} xsi:type="xs:long">1</n>`, x.element('n', type))
                ).not.to.throw();
            }
        });

        test('Rejects the xsi:type before anything else about the element', () => {
            for (const document of [
                `<n other="1" ${xsi} xsi:type="x">1</n>`,
                `<n ${xsi} xsi:nil="true" xsi:type="x"/>`,
                `<n ${xsi} xsi:type="x">not an int</n>`,
            ]) {
                expectInvalid(
                    () => parse(document, x.element('n', x.int(), { nillable: true })),
                    /which is not a type `n` may have/v,
                    { path: '/n/@xsi:type' }
                );
            }
            expect(() =>
                parse(`<n ${xsi} xsi:type="un:bound">1</n>`, x.element('n', x.int()))
            ).to.throw(XeneverValidationError);
        });

        test('Validates the default value as the type selected', () => {
            const digits = x.named('Digits', x.string({ pattern: '\\d+' }));
            const element = x.element('n', x.string(), { default: 'abc', types: () => [digits] });
            expect(parse(`<n/>`, element)).to.equal('abc');
            expectInvalid(() => parse(`<n ${xsi} xsi:type="Digits"/>`, element), /pattern/v, {
                path: '/n',
            });
        });

        test('Compares a fixed value as the type selected reads it', () => {
            const element = x.element('n', x.string(), { fixed: 'abc' });
            expect(parse(`<n ${xsi} ${xs} xsi:type="xs:token"> abc </n>`, element)).to.equal(
                ' abc '
            );
            expectInvalid(() => parse(`<n> abc </n>`, element), /must be "abc"/v, { path: '/n' });
            expectInvalid(
                () => parse(`<n ${xsi} ${xs} xsi:type="xs:token">abd</n>`, element),
                /must be "abc"/v,
                { path: '/n' }
            );
        });

        test('Rejects every value when the fixed value is not valid for the type selected', () => {
            const digits = x.named('Digits', x.string({ pattern: '\\d+' }));
            const element = x.element('n', x.string(), { fixed: 'abc', types: () => [digits] });
            expectInvalid(
                () => parse(`<n ${xsi} xsi:type="Digits">123</n>`, element),
                /must be "abc"/v,
                {
                    path: '/n',
                }
            );
        });

        test('Accepts a built-in list, or xs:anySimpleType, where xs:anySimpleType is', () => {
            const anySimpleType = x.named('anySimpleType', x.string(), {
                namespace: 'http://www.w3.org/2001/XMLSchema',
            });
            expect(
                parse(
                    `<n ${xsi} ${xs} xsi:type="xs:NMTOKENS"> a b </n>`,
                    x.element('n', anySimpleType)
                )
            ).to.equal(' a b ');
            expect(
                parse(
                    `<n ${xsi} ${xs} xsi:type="xs:anySimpleType"> a </n>`,
                    x.element('n', x.union([anySimpleType, x.int()]))
                )
            ).to.equal(' a ');
        });

        test('Reads a nil element as null', () => {
            const element = x.element('n', x.int(), { nillable: true });
            expect(parse(`<n ${xsi} ${xs} xsi:nil="true" xsi:type="xs:short"/>`, element)).to.equal(
                null
            );
        });

        test('Records the IDs of the type selected', () => {
            const element = x.element(
                'r',
                x.complex({ content: x.sequence([x.element('n', x.string(), { maxOccurs: 2 })]) })
            );
            expect(parse(`<r><n>a</n><n>a</n></r>`, element)).to.deep.equal({
                attributes: {},
                children: { n: ['a', 'a'] },
            });
            expectInvalid(
                () =>
                    parse(
                        `<r ${xsi} ${xs}><n xsi:type="xs:ID">a</n><n xsi:type="xs:ID">a</n></r>`,
                        element
                    ),
                /already the ID/v,
                { path: '/r/n[2]' }
            );
        });

        test('Compares identity constraint fields as the type selected reads them', () => {
            const element = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.element('n', x.string(), { maxOccurs: 2 })]),
                }),
                { identity: [x.unique('u', 'n', ['.'])] }
            );
            expect(parse(`<r><n>a</n><n> a</n></r>`, element)).to.deep.equal({
                attributes: {},
                children: { n: ['a', ' a'] },
            });
            expect(() =>
                parse(`<r ${xsi} ${xs}><n>a</n><n xsi:type="xs:token"> a</n></r>`, element)
            ).to.throw(XeneverValidationError);
        });
    });

    suite('xsi:type', () => {
        const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
        const shape = x.complex({
            name: 'Shape',
            attributes: [x.attribute('id', x.token())],
        });
        const circle = x.complex({
            name: 'Circle',
            namespace: 'urn:shapes',
            attributes: [x.attribute('id', x.token()), x.attribute('radius', x.int())],
            content: x.sequence([x.element('label', x.string(), { minOccurs: 0 })]),
        });
        const any = x.element('any', shape, { types: () => [circle] });

        test('Reads an element with types as its declared type, saying which', () => {
            expect(parse('<any id="a"/>', any)).to.deep.equal({
                type: 'Shape',
                attributes: { id: 'a' },
            });
        });

        test('Reads an element as the type its xsi:type names', () => {
            expect(
                parse(
                    `<any ${xsi} xmlns:s="urn:shapes" xsi:type="s:Circle" radius="02"><label>big</label></any>`,
                    any
                )
            ).to.deep.equal({
                type: 'Circle',
                attributes: { radius: 2 },
                children: { label: 'big' },
            });
        });

        test('Puts the type before the attributes and content', () => {
            const value = parse(
                `<any ${xsi} xmlns="urn:shapes" xsi:type="Circle"/>`,
                x.element('any', shape, { namespace: 'urn:shapes', types: () => [circle] })
            );
            expect(Object.keys(value)).to.deep.equal(['type', 'attributes', 'children']);
        });

        test('Resolves an unprefixed name against the default namespace', () => {
            const inDefault = `<any ${xsi} xmlns="urn:shapes" xsi:type="Circle"/>`;
            expect(
                parse(
                    inDefault,
                    x.element('any', shape, { namespace: 'urn:shapes', types: () => [circle] })
                )
            ).to.include({ type: 'Circle' });
            expectInvalid(
                () => parse(`<any ${xsi} xsi:type="Circle"/>`, any),
                /^`xsi:type` names `Circle`, which is not a type `any` may have/v,
                { path: '/any/@xsi:type', line: 1 }
            );
        });

        test('Accepts the declared type by name, on an element with or without types', () => {
            expect(parse(`<any ${xsi} xsi:type="Shape" id="a"/>`, any)).to.deep.equal({
                type: 'Shape',
                attributes: { id: 'a' },
            });
            expect(
                parse(`<one ${xsi} xsi:type="Shape" id="a"/>`, x.element('one', shape))
            ).to.deep.equal({ attributes: { id: 'a' } });
        });

        test('Says the type by its key', () => {
            const keyed = x.complex({ name: 'Shape', namespace: 'urn:other', key: 'OtherShape' });
            const either = x.element('either', shape, { types: () => [keyed] });
            expect(
                parse(`<either ${xsi} xmlns:o="urn:other" xsi:type="o:Shape"/>`, either)
            ).to.deep.equal({ type: 'OtherShape', attributes: {} });
        });

        test('Reads text content of the type selected', () => {
            const text = x.complex({ name: 'Text', text: x.string() });
            const count = x.complex({ name: 'Count', text: x.int({ maxInclusive: 5 }) });
            const value = x.element('value', text, { types: () => [count], default: '4' });
            expect(parse(`<value ${xsi} xsi:type="Count"> 3 </value>`, value)).to.deep.equal({
                type: 'Count',
                attributes: {},
                text: 3,
            });
            expect(parse(`<value ${xsi} xsi:type="Count"/>`, value)).to.include({ text: 4 });
            expect(parse('<value> 3 </value>', value)).to.include({ type: 'Text', text: ' 3 ' });
        });

        suite('Fixed values in the type selected', () => {
            const decimal = x.complex({ name: 'Decimal', text: x.decimal() });
            const integer = x.complex({ name: 'Integer', text: x.integer() });
            const small = x.complex({ name: 'Small', text: x.integer({ maxInclusive: 5 }) });
            const fixed = x.element('v', decimal, { types: () => [integer, small], fixed: '1' });
            const seven = x.element('v', decimal, { types: () => [small], fixed: '7' });

            test('Compares a fixed value as the type selected reads it', () => {
                expect(parse(`<v ${xsi} xsi:type="Integer">1</v>`, fixed)).to.deep.equal({
                    type: 'Integer',
                    attributes: {},
                    text: 1,
                });
                expect(parse(`<v ${xsi} xsi:type="Integer"/>`, fixed)).to.include({ text: 1 });
                expect(parse('<v>1.00</v>', fixed)).to.include({ type: 'Decimal', text: '1' });
            });

            test('Rejects another value of the type selected', () => {
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="Integer">2</v>`, fixed),
                    /^Element `v` must be "1"/v,
                    { path: '/v' }
                );
            });

            test('Rejects every value of a type the fixed value is not valid for', () => {
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="Small">5</v>`, seven),
                    /^Element `v` must be "7"/v,
                    { path: '/v' }
                );
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="Small"/>`, seven),
                    /^"7" is outside `maxInclusive` 5/v,
                    { path: '/v' }
                );
            });
        });

        suite('Default and fixed values of content in the type selected', () => {
            const optional = x.choice([x.element('b', x.string())], { minOccurs: 0 });
            const mixed = x.complex({ name: 'Mixed', mixed: true, content: optional });
            const moreMixed = x.complex({
                name: 'MoreMixed',
                mixed: true,
                content: x.sequence([optional, x.element('c', x.string(), { minOccurs: 0 })]),
            });
            const elements = x.complex({ name: 'Elements', content: optional });
            const empty = x.complex({ name: 'Empty' });
            const number = x.complex({ name: 'Number', text: x.int() });
            const types = () => [moreMixed, elements, empty, number];
            const defaulted = x.element('v', mixed, { types, default: '1' });
            const fixed = x.element('v', mixed, { types, fixed: '1' });

            test('Reads an empty element as the type selected holds its default', () => {
                expect(parse(`<v ${xsi} xsi:type="MoreMixed"/>`, defaulted)).to.deep.equal({
                    type: 'MoreMixed',
                    attributes: {},
                    children: [{ name: '#text', value: '1' }],
                });
                expect(parse(`<v ${xsi} xsi:type="Number"/>`, defaulted)).to.include({ text: 1 });
                expect(
                    parse(
                        `<v ${xsi} xsi:type="Elements"/>`,
                        x.element('v', mixed, { types, default: ' ' })
                    )
                ).to.deep.equal({ type: 'Elements', attributes: {}, children: {} });
                expect(
                    parse(
                        `<v ${xsi} xsi:type="Empty"/>`,
                        x.element('v', mixed, { types, default: '' })
                    )
                ).to.deep.equal({ type: 'Empty', attributes: {} });
            });

            test('Rejects an empty element when the type selected can not hold its default', () => {
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="Elements"/>`, defaulted),
                    /^Text is not allowed in `v`, which has element-only content/v,
                    { path: '/v' }
                );
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="Empty"/>`, defaulted),
                    /^`v` must be empty/v,
                    { path: '/v' }
                );
            });

            test('Compares a fixed value of mixed content as written, and of text as a value', () => {
                expect(parse(`<v ${xsi} xsi:type="MoreMixed">1</v>`, fixed)).to.deep.equal({
                    type: 'MoreMixed',
                    attributes: {},
                    children: [{ name: '#text', value: '1' }],
                });
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="MoreMixed">01</v>`, fixed),
                    /^Element `v` must be "1"/v,
                    { path: '/v' }
                );
                expect(parse(`<v ${xsi} xsi:type="Number">01</v>`, fixed)).to.include({ text: 1 });
            });

            test('Allows no child elements, and compares no text of element-only content', () => {
                expectInvalid(
                    () => parse(`<v ${xsi} xsi:type="Elements"><b>1</b></v>`, fixed),
                    /^Element `b` is not allowed: `v` has a fixed value/v,
                    { path: '/v/b' }
                );
                expect(parse(`<v ${xsi} xsi:type="Elements"> </v>`, fixed)).to.deep.equal({
                    type: 'Elements',
                    attributes: {},
                    children: {},
                });
            });
        });

        test('Rejects content the type selected does not allow', () => {
            expectInvalid(
                () =>
                    parse(
                        `<any ${xsi} xmlns:s="urn:shapes" xsi:type="s:Circle" radius="big"/>`,
                        any
                    ),
                /not a valid int/v,
                { path: '/any/@radius' }
            );
            expectInvalid(
                () => parse('<any radius="1"/>', any),
                /^Attribute `radius` is not declared on `any`/v,
                { path: '/any/@radius' }
            );
        });

        test('Rejects a type the element does not list', () => {
            expectInvalid(
                () =>
                    parse(
                        `<one ${xsi}\n  xmlns:s="urn:shapes" xsi:type="s:Circle"/>`,
                        x.element('one', shape)
                    ),
                /^`xsi:type` names `Circle` in `urn:shapes`, which is not a type `one` may have/v,
                { path: '/one/@xsi:type', line: 2, column: 24 }
            );
            expectInvalid(
                () =>
                    parse(
                        `<one ${xsi} xsi:type="Shape"/>`,
                        x.element('one', x.complex({ attributes: [] }))
                    ),
                /^`xsi:type` names `Shape`, which is not a type `one` may have/v,
                { path: '/one/@xsi:type' }
            );
        });

        test('Rejects a value that is not a QName, or whose prefix is not declared', () => {
            expectInvalid(() => parse(`<any ${xsi} xsi:type="a b"/>`, any), /./v, {
                path: '/any/@xsi:type',
            });
            expectInvalid(() => parse(`<any ${xsi} xsi:type="s:Circle"/>`, any), /prefix/v, {
                path: '/any/@xsi:type',
            });
        });

        test('Needs an xsi:type on an element of an abstract type', () => {
            const base = x.complex({ name: 'Base', abstract: true });
            const element = x.element('e', base, { types: () => [circle], nillable: true });
            expectInvalid(
                () => parse('<e/>', element),
                /^The type of `e` is abstract, so it needs an `xsi:type` naming the type it has/v,
                { path: '/e', line: 1, column: 1 }
            );
            expectInvalid(
                () => parse(`<e ${xsi} xsi:nil="true"/>`, element),
                /^The type of `e` is abstract/v,
                { path: '/e' }
            );
            expectInvalid(
                () => parse(`<e ${xsi} xsi:type="Base"/>`, element),
                /^`xsi:type` names the type of `e`, which is abstract/v,
                { path: '/e/@xsi:type' }
            );
            expect(
                parse(`<e ${xsi} xmlns:s="urn:shapes" xsi:type="s:Circle"/>`, element)
            ).to.include({ type: 'Circle' });
            expectInvalid(
                () => parse('<e/>', x.element('e', base)),
                /^The type of `e` is abstract/v,
                { path: '/e' }
            );
        });

        test('Reads a nil element as null, validating attributes against the type selected', () => {
            const nillable = x.element('any', shape, { types: () => [circle], nillable: true });
            const document = (attributes: string): string =>
                `<any ${xsi} xmlns:s="urn:shapes" xsi:nil="true" xsi:type="s:Circle" ${attributes}/>`;
            expect(parse(document('radius="1"'), nillable)).to.equal(null);
            expectInvalid(() => parse(document('radius="big"'), nillable), /./v, {
                path: '/any/@radius',
            });
            expectInvalid(
                () => parse(`<any ${xsi} xsi:nil="true" radius="1"/>`, nillable),
                /^Attribute `radius` is not declared/v,
                { path: '/any/@radius' }
            );
        });

        test('Reads a child element with types', () => {
            const list = x.element(
                'list',
                x.complex({
                    content: x.sequence([
                        x.element('shape', shape, {
                            types: () => [circle],
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            expect(
                parse(
                    `<list ${xsi} xmlns:s="urn:shapes"><shape/><shape xsi:type="s:Circle"/></list>`,
                    list
                )
            ).to.deep.equal({
                attributes: {},
                children: {
                    shape: [
                        { type: 'Shape', attributes: {} },
                        { type: 'Circle', attributes: {}, children: {} },
                    ],
                },
            });
        });

        test('Reads a recursive type an xsi:type selects', () => {
            const node = x.complex({ name: 'Node' });
            const child: x.Element = x.element('node', node, {
                types: (): x.ComplexType[] => [
                    x.complex({
                        name: 'Tree',
                        content: x.sequence([
                            x.lazy((): x.Element => child, {
                                minOccurs: 0,
                                maxOccurs: 'unbounded',
                            }),
                        ]),
                    }),
                ],
            });
            expect(
                parse(
                    `<node ${xsi} xsi:type="Tree"><node xsi:type="Tree"><node/></node></node>`,
                    child
                )
            ).to.deep.equal({
                type: 'Tree',
                attributes: {},
                children: {
                    node: [
                        {
                            type: 'Tree',
                            attributes: {},
                            children: { node: [{ type: 'Node', attributes: {} }] },
                        },
                    ],
                },
            });
        });

        test('Compares identity constraint fields by the type selected', () => {
            const list = x.element(
                'list',
                x.complex({
                    content: x.sequence([
                        x.element('shape', shape, {
                            types: () => [circle],
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                }),
                { identity: [x.unique('radius', 'shape', ['@radius'])] }
            );
            const document = (radius: string): string =>
                `<list ${xsi} xmlns:s="urn:shapes"><shape xsi:type="s:Circle" radius="1"/><shape xsi:type="s:Circle" radius="${radius}"/></list>`;
            expect(parse(document('2'), list)).to.have.property('children');
            expectInvalid(() => parse(document('01'), list), /radius/v, {
                path: '/list/shape[2]',
            });
        });

        test('Selects the type of an element a wildcard validates, and of one it has no declaration for', () => {
            const open = x.element(
                'open',
                x.complex({
                    content: x.sequence([
                        x.any({
                            processContents: 'lax',
                            declarations: () => [any],
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            expect(
                parse(
                    `<open ${xsi} xmlns:s="urn:shapes"><any xsi:type="s:Circle" radius="1"/></open>`,
                    open
                )
            ).to.have.nested.property('children.#any[0].localName', 'any');
            expectInvalid(
                () =>
                    parse(
                        `<open ${xsi} xmlns:s="urn:shapes"><any xsi:type="s:Circle" radius="big"/></open>`,
                        open
                    ),
                /./v,
                { path: '/open/any/@radius' }
            );
            expectInvalid(
                () => parse(`<open ${xsi}><other xsi:type="Shape"/></open>`, open),
                /^`xsi:type` names `Shape`, which is not a type `other` may have/v,
                { path: '/open/other/@xsi:type' }
            );
            const typed = x.element(
                'open',
                x.complex({
                    content: x.sequence([
                        x.any({
                            processContents: 'lax',
                            types: () => [circle],
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            expect(
                parse(
                    `<open ${xsi} xmlns:s="urn:shapes"><other xsi:type="s:Circle" radius="1"/></open>`,
                    typed
                )
            ).to.have.nested.property('children.#any[0].localName', 'other');
            expectInvalid(
                () =>
                    parse(
                        `<open ${xsi} xmlns:s="urn:shapes"><other xsi:type="s:Circle" radius="big"/></open>`,
                        typed
                    ),
                /./v,
                { path: '/open/other/@radius' }
            );
        });
    });

    suite('xsi:type on an element of xs:anyType', () => {
        const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
        const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
        const dated = x.element('item', x.date());
        const anyType = x.complex({
            name: 'anyType',
            namespace: 'http://www.w3.org/2001/XMLSchema',
            mixed: true,
            attributes: [x.anyAttribute({ processContents: 'lax' })],
            content: x.sequence([
                x.any({
                    processContents: 'lax',
                    declarations: () => [dated],
                    minOccurs: 0,
                    maxOccurs: 'unbounded',
                }),
            ]),
        });
        const orderType = x.complex({
            name: 'Order',
            attributes: [x.attribute('id', x.id())],
            content: x.sequence([x.element('item', x.int(), { maxOccurs: 'unbounded' })]),
        });
        const codeType = x.named('Code', x.token({ maxLength: 2 }));
        const anything = x.element('anything', anyType, { types: () => [orderType, codeType] });

        test('Accepts its own type, and reads anything laxly without an xsi:type', () => {
            expect(parse(`<anything ${xsi} ${xs} xsi:type="xs:anyType">a</anything>`, anything))
                .to.have.property('children')
                .that.deep.equals([{ name: '#text', value: 'a' }]);
            expectInvalid(
                () => parse(`<anything><item>1</item></anything>`, anything),
                /not a valid date/v,
                { path: '/anything/item' }
            );
        });

        test('Validates as a complex type it lists, reading what it holds unvalidated', () => {
            const document = (text: string): string =>
                `<anything ${xsi} xsi:type="Order" id="a"><item>${text}</item></anything>`;
            expect(parse(document('1'), anything)).to.deep.equal({
                attributes: { '#any': [{ namespace: null, localName: 'id', value: 'a' }] },
                children: [
                    {
                        name: '#any',
                        value: {
                            kind: 'element',
                            namespace: null,
                            localName: 'item',
                            attributes: [],
                            children: [{ kind: 'text', text: '1' }],
                            inScopeNamespaces: {
                                xml: 'http://www.w3.org/XML/1998/namespace',
                                xsi: 'http://www.w3.org/2001/XMLSchema-instance',
                            },
                            location: {
                                line: 1,
                                column: 89,
                                offset: 88,
                                path: '/anything/item',
                            },
                        },
                    },
                ],
            });
            expectInvalid(() => parse(document('x'), anything), /not a valid int/v, {
                path: '/anything/item',
            });
        });

        test('Validates as a simple type it lists, or any built-in type', () => {
            expect(parse(`<anything ${xsi} xsi:type="Code">ab</anything>`, anything)).to.deep.equal(
                {
                    attributes: {},
                    children: [{ name: '#text', value: 'ab' }],
                }
            );
            expectInvalid(
                () => parse(`<anything ${xsi} xsi:type="Code">abc</anything>`, anything),
                /has length 3/v,
                { path: '/anything' }
            );
            expect(
                parse(`<anything ${xsi} ${xs} xsi:type="xs:int">1</anything>`, anything)
            ).to.deep.equal({ attributes: {}, children: [{ name: '#text', value: '1' }] });
            for (const document of [
                `<anything ${xsi} ${xs} xsi:type="xs:int">a</anything>`,
                `<anything ${xsi} ${xs} xsi:type="xs:int" a="1">1</anything>`,
                `<anything ${xsi} ${xs} xsi:type="xs:int"><item>1</item></anything>`,
            ]) {
                expect(() => parse(document, anything)).to.throw(XeneverValidationError);
            }
        });

        test('Rejects a type named xs:anyType without its shape', () => {
            const xsd = 'http://www.w3.org/2001/XMLSchema';
            const anyContent = x.sequence([
                x.any({ processContents: 'lax', minOccurs: 0, maxOccurs: 'unbounded' }),
            ]);
            const anyAttributes = [x.anyAttribute({ processContents: 'lax' })];
            for (const type of [
                x.complex({ name: 'anyType', namespace: xsd }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    abstract: true,
                    mixed: true,
                    attributes: anyAttributes,
                    content: anyContent,
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.choice([
                        x.any({ processContents: 'lax', minOccurs: 0, maxOccurs: 'unbounded' }),
                    ]),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence(
                        [x.any({ processContents: 'lax', minOccurs: 0, maxOccurs: 'unbounded' })],
                        { maxOccurs: 2 }
                    ),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence([x.any({ minOccurs: 0, maxOccurs: 'unbounded' })]),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: [x.anyAttribute({ processContents: 'skip' })],
                    content: anyContent,
                }),
                x.complex({ name: 'anyType', namespace: xsd, text: x.string() }),
                x.complex({ name: 'anyType', namespace: xsd, attributes: anyAttributes }),
                x.complex({ name: 'anyType', namespace: xsd, content: anyContent }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: [...anyAttributes, x.attribute('id', x.int())],
                    content: anyContent,
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: [x.anyAttribute({ namespace: ['urn:a'] })],
                    content: anyContent,
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence([
                        x.any({ notNamespace: ['urn:a'], minOccurs: 0, maxOccurs: 'unbounded' }),
                    ]),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence([x.any({ maxOccurs: 'unbounded' })]),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence([x.any({ minOccurs: 0, maxOccurs: 3 })]),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence([
                        x.any({ minOccurs: 0, maxOccurs: 'unbounded' }),
                        x.element('a', x.string(), { minOccurs: 0 }),
                    ]),
                }),
                x.complex({
                    name: 'anyType',
                    namespace: xsd,
                    mixed: true,
                    attributes: anyAttributes,
                    content: x.sequence([x.element('a', x.string(), { minOccurs: 0 })]),
                }),
            ]) {
                expect(() => parse('<anything/>', x.element('anything', type)))
                    .to.throw(XeneverInvalidSchemaError)
                    .that.includes({ path: '/type' })
                    .and.has.property('message')
                    .that.matches(
                        /^A complex type named `anyType` in the XML Schema namespace is read as `xs:anyType`, so it needs `xs:anyType`'s shape/v
                    );
            }
        });

        test('Accepts a type named anyType in another namespace, whatever its content', () => {
            const empty = x.element('anything', x.complex({ name: 'anyType', namespace: 'urn:a' }));
            expect(parse('<anything/>', empty)).to.deep.equal({ attributes: {} });
        });

        test('Leaves what the type selected holds unvalidated by its own wildcards', () => {
            const strictAnyType = x.complex({
                name: 'anyType',
                namespace: 'http://www.w3.org/2001/XMLSchema',
                mixed: true,
                attributes: [
                    x.anyAttribute({
                        processContents: 'lax',
                        declarations: () => [x.attribute('id', x.int())],
                    }),
                ],
                content: x.sequence([
                    x.any({ processContents: 'lax', minOccurs: 0, maxOccurs: 'unbounded' }),
                ]),
            });
            const element = x.element('anything', strictAnyType, { types: () => [orderType] });
            expect(
                parse(`<anything ${xsi} xsi:type="Order" id="a"><item>1</item></anything>`, element)
                    .attributes
            ).to.deep.equal({ '#any': [{ namespace: null, localName: 'id', value: 'a' }] });
        });

        test('Rejects a type it neither lists nor has as a built-in type', () => {
            const blocked = x.element('anything', anyType, { blockBuiltins: true });
            for (const [document, element] of [
                [`<anything ${xsi} xsi:type="Other">1</anything>`, anything],
                [`<anything ${xsi} ${xs} xsi:type="xs:int">1</anything>`, blocked],
            ] as const) {
                expectInvalid(
                    () => parse(document, element),
                    /which is not a type `anything` may have/v,
                    { path: '/anything/@xsi:type' }
                );
            }
        });

        test('Records the IDs of the type selected', () => {
            const list = x.element(
                'list',
                x.complex({
                    content: x.sequence([
                        x.element('anything', anyType, {
                            types: () => [orderType],
                            maxOccurs: 'unbounded',
                        }),
                    ]),
                })
            );
            const ordered = '<anything xsi:type="Order" id="a"><item>1</item></anything>';
            const document = `<list ${xsi}>${ordered}${ordered}</list>`;
            expectInvalid(() => parse(document, list), /already the ID/v, {
                path: '/list/anything[2]/@id',
            });
        });
    });

    suite('Abstract elements', () => {
        const head = x.element('head', x.string(), { abstract: true });
        const member = x.element('member', x.string());

        test('Rejects an abstract root', () => {
            expectInvalid(
                () => parse('<head>a</head>', head),
                /^Element `head` is abstract, so can not be in a document/v,
                { path: '/head', line: 1, column: 1 }
            );
        });

        test('Never matches an abstract element in a content model', () => {
            const list = x.element(
                'list',
                x.complex({ content: x.choice([head, member], { maxOccurs: 'unbounded' }) })
            );
            expect(parse('<list><member>a</member></list>', list)).to.deep.equal({
                attributes: {},
                children: { member: ['a'] },
            });
            expectInvalid(
                () => parse('<list><member>a</member><head>b</head></list>', list),
                /^Element `head` is not expected here; expected `member` or the end of `list`/v,
                { path: '/list/head' }
            );
        });

        test('Rejects content that needs an abstract element', () => {
            const list = x.element('list', x.complex({ content: x.sequence([head]) }));
            expectInvalid(
                () => parse('<list/>', list),
                /^Element `list` can not be valid: its content needs an element that can never occur/v,
                { path: '/list' }
            );
            expectInvalid(
                () => parse('<list><head>a</head></list>', list),
                /^Element `head` is not expected here \(at/v,
                { path: '/list/head' }
            );
        });

        test('Rejects an abstract element a wildcard validates', () => {
            const open = x.element(
                'open',
                x.complex({ content: x.sequence([x.any({ declarations: () => [head] })]) })
            );
            expectInvalid(
                () => parse('<open><head>a</head></open>', open),
                /^Element `head` is abstract/v,
                { path: '/open/head' }
            );
        });
    });

    suite('Standard Schema', () => {
        const n = x.element('n', x.int());

        test('Returns the value', () => {
            expect(n['~standard'].validate('<n>1</n>')).to.deep.equal({ value: 1 });
            expect(n['~standard']).to.include({ version: 1, vendor: 'xenever' });
        });

        test('Returns a document error as an issue with the path as steps', () => {
            const result = order['~standard'].validate(
                '<order><id>A</id><item sku="x"><price>?</price></item></order>'
            );
            expect(result).to.deep.equal({
                issues: [
                    {
                        message:
                            '"?" is not a valid decimal (at /order/item/price, line 1, column 32)',
                        path: ['order', 'item', 'price'],
                    },
                ],
            });
        });

        test('Returns an error about the whole document without a path', () => {
            expect(n['~standard'].validate('<n>')).to.have.nested.property(
                'issues[0].path',
                undefined
            );
        });

        test('Returns xsi:type as an issue', () => {
            expect(
                n['~standard'].validate(
                    '<n xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="x"/>'
                )
            ).to.have.nested.property('issues[0].path[1]', '@xsi:type');
        });

        test('Returns an issue for a value that is not a string', () => {
            expect(n['~standard'].validate(1)).to.deep.equal({
                issues: [{ message: 'Expected an XML string' }],
            });
        });

        test('Is not enumerable, so the declaration stays plain data', () => {
            expect(Object.keys(n)).to.deep.equal(['kind', 'name', 'type']);
            expect(JSON.stringify(n)).to.equal(
                '{"kind":"element","name":"n","type":{"kind":"int"}}'
            );
        });
    });
});
