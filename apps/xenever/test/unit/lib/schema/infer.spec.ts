import type { StandardSchemaV1 } from '@standard-schema/spec';
import { expectTypeOf } from 'expect-type';
import { suite, test } from 'mocha-chain';
import { x } from 'xenever';

/**
 * Types a declaration's value, to assert on it.
 *
 * @param declaration - an element declaration or a type
 * @returns the declaration itself at runtime, typed as the value `parse` would return
 */
const inferred = <T>(declaration: T): x.Infer<T> => declaration as never;

/**
 * A flag only known at runtime, so typed `boolean`.
 *
 * @returns `true`
 */
const isKnownAtRuntime = (): boolean => Math.random() >= 0;

suite('Infer', () => {
    suite('Simple types', () => {
        test('String types are strings', () => {
            expectTypeOf<x.Infer<ReturnType<typeof x.token>>>().toEqualTypeOf<string>();
            expectTypeOf<x.Infer<ReturnType<typeof x.anyUri>>>().toEqualTypeOf<string>();
        });

        test('Number types are numbers', () => {
            expectTypeOf<x.Infer<ReturnType<typeof x.int>>>().toEqualTypeOf<number>();
            expectTypeOf<x.Infer<ReturnType<typeof x.double>>>().toEqualTypeOf<number>();
            const integer = x.integer();
            expectTypeOf(inferred(integer)).toEqualTypeOf<number>();
        });

        test('Big integer types flagged bigint are bigints', () => {
            const integer = x.integer({ bigint: true, minInclusive: 0 });
            expectTypeOf(inferred(integer)).toEqualTypeOf<bigint>();
        });

        test('Decimal, date and binary types are strings', () => {
            expectTypeOf<x.Infer<ReturnType<typeof x.decimal>>>().toEqualTypeOf<string>();
            expectTypeOf<x.Infer<ReturnType<typeof x.dateTime>>>().toEqualTypeOf<string>();
            expectTypeOf<x.Infer<ReturnType<typeof x.hexBinary>>>().toEqualTypeOf<string>();
        });

        test('Boolean is a boolean', () => {
            expectTypeOf<x.Infer<ReturnType<typeof x.boolean>>>().toEqualTypeOf<boolean>();
        });

        test('QName is a namespace and local name', () => {
            expectTypeOf<x.Infer<ReturnType<typeof x.qname>>>().toEqualTypeOf<{
                namespace: string | null;
                localName: string;
            }>();
        });

        test('Enumerations are literal unions', () => {
            const color = x.token({ enumeration: ['red', 'green'] });
            expectTypeOf(inferred(color)).toEqualTypeOf<'green' | 'red'>();
            const small = x.int({ enumeration: [1, 2] });
            expectTypeOf(inferred(small)).toEqualTypeOf<1 | 2>();
            const big = x.long({ bigint: true, enumeration: ['-5', '9007199254740993'] });
            expectTypeOf(inferred(big)).toEqualTypeOf<-5n | 9_007_199_254_740_993n>();
        });

        test('Enumerated dates stay strings, as they match by value', () => {
            const day = x.date({ enumeration: ['2026-11-12Z'] });
            expectTypeOf(inferred(day)).toEqualTypeOf<string>();
        });

        test('Enumerated binary values and QNames keep their types, as they match by value', () => {
            const hex = x.hexBinary({ enumeration: ['0A'] });
            expectTypeOf(inferred(hex)).toEqualTypeOf<string>();
            const name = x.qname({ enumeration: ['p:a'], namespaces: { p: 'urn:p' } });
            expectTypeOf(inferred(name)).toEqualTypeOf<x.QNameValue>();
        });

        test('Enumerated unions are unions of their members', () => {
            const either = x.union([x.int(), x.token()], { enumeration: ['1', 'none'] });
            expectTypeOf(inferred(either)).toEqualTypeOf<number | string>();
        });

        test('Enumerated lists are arrays of their items', () => {
            const pair = x.list(x.int({ enumeration: [1, 2] }), { enumeration: ['1 2'] });
            expectTypeOf(inferred(pair)).toEqualTypeOf<(1 | 2)[]>();
        });

        test('Lists are arrays', () => {
            const numbers = x.list(x.int(), { maxLength: 3 });
            expectTypeOf(inferred(numbers)).toEqualTypeOf<number[]>();
        });

        test('Unions are unions', () => {
            const mixed = x.union([x.int(), x.token({ enumeration: ['none'] })]);
            expectTypeOf(inferred(mixed)).toEqualTypeOf<'none' | number>();
        });
    });

    suite('Elements', () => {
        test('A simple-typed element is its value', () => {
            const price = x.element('price', x.decimal());
            expectTypeOf(inferred(price)).toEqualTypeOf<string>();
        });

        test('A complex type always has attributes', () => {
            const empty = x.element('empty', x.complex());
            expectTypeOf(inferred(empty)).toEqualTypeOf<{ attributes: x.NoProperties }>();
        });

        test('Attributes are optional unless required', () => {
            const item = x.element(
                'item',
                x.complex({
                    attributes: [
                        x.attribute('sku', x.token(), { use: 'required' }),
                        x.attribute('qty', x.int()),
                        x.attribute('lang', x.language(), {
                            namespace: 'http://www.w3.org/XML/1998/namespace',
                            key: 'xmlLang',
                        }),
                    ],
                })
            );
            expectTypeOf(inferred(item)).toEqualTypeOf<{
                attributes: { sku: string; qty?: number; xmlLang?: string };
            }>();
        });

        test('Text content is `text`', () => {
            const amount = x.element(
                'amount',
                x.complex({ attributes: [x.attribute('currency', x.token())], text: x.decimal() })
            );
            expectTypeOf(inferred(amount)).toEqualTypeOf<{
                attributes: { currency?: string };
                text: string;
            }>();
        });

        test('The element builder is a Standard Schema of its value', () => {
            const price = x.element('price', x.decimal());
            expectTypeOf(price).toExtend<StandardSchemaV1<string, string>>();
        });
    });

    suite('Children', () => {
        test('A sequence flattens into one object', () => {
            const order = x.element(
                'order',
                x.complex({
                    content: x.sequence([
                        x.element('id', x.token()),
                        x.element('note', x.string(), { minOccurs: 0 }),
                        x.element('item', x.int(), { maxOccurs: 'unbounded' }),
                        x.element('tag', x.token(), { minOccurs: 0, maxOccurs: 3 }),
                    ]),
                })
            );
            expectTypeOf(inferred(order)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { id: string; item: number[]; note?: string; tag?: string[] };
            }>();
        });

        test('An occurrence inherited from a group applies to its elements', () => {
            const order = x.element(
                'order',
                x.complex({
                    content: x.sequence([
                        x.sequence([x.element('a', x.int())], { maxOccurs: 2 }),
                        x.sequence([x.element('b', x.int())], { minOccurs: 0 }),
                    ]),
                })
            );
            expectTypeOf(inferred(order)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { a: number[]; b?: number };
            }>();
        });

        test('An element declared twice is an array', () => {
            const order = x.element(
                'order',
                x.complex({
                    content: x.sequence([
                        x.element('a', x.int(), { minOccurs: 0 }),
                        x.element('b', x.int()),
                        x.element('a', x.int()),
                    ]),
                })
            );
            expectTypeOf(inferred(order)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { a: number[]; b: number };
            }>();
        });

        test('A choice is a union of objects', () => {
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
            expectTypeOf(inferred(shape)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children:
                    | { circle: number; width?: never; height?: never }
                    | { width: number; height: number; circle?: never };
            }>();
        });

        test('A choice in a sequence keeps keys of the sequence in each branch', () => {
            const shape = x.element(
                'shape',
                x.complex({
                    content: x.sequence([
                        x.element('id', x.token()),
                        x.choice([x.element('a', x.int()), x.element('b', x.int())], {
                            minOccurs: 0,
                        }),
                    ]),
                })
            );
            expectTypeOf(inferred(shape)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children:
                    | { id: string; a?: number; b?: never }
                    | { id: string; b?: number; a?: never };
            }>();
        });

        test('A repeated choice has every key optional', () => {
            const list = x.element(
                'list',
                x.complex({
                    content: x.choice([x.element('a', x.int()), x.element('b', x.token())], {
                        maxOccurs: 'unbounded',
                    }),
                })
            );
            expectTypeOf(inferred(list)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { a?: number[]; b?: string[] };
            }>();
        });

        test('Choices of up to 64 combinations are a union, and of more than 64 have every key optional', () => {
            const a = x.choice([x.element('a1', x.int()), x.element('a2', x.int())]);
            const b = x.choice([x.element('b1', x.int()), x.element('b2', x.int())]);
            const c = x.choice([x.element('c1', x.int()), x.element('c2', x.int())]);
            const d = x.choice([x.element('d1', x.int()), x.element('d2', x.int())]);
            const e = x.choice([x.element('e1', x.int()), x.element('e2', x.int())]);
            const f = x.choice([x.element('f1', x.int()), x.element('f2', x.int())]);
            const g = x.choice([x.element('g1', x.int()), x.element('g2', x.int())]);
            const id = x.element('id', x.int());
            const few = x.element('e', x.complex({ content: x.sequence([a, b, c, d, e, f, id]) }));
            expectTypeOf(inferred(few).children)
                .extract<{ a1: number }>()
                .toHaveProperty('a2')
                .toEqualTypeOf<undefined>();
            const many = x.element(
                'e',
                x.complex({ content: x.sequence([a, b, c, d, e, f, g, id]) })
            );
            expectTypeOf(inferred(many).children).toEqualTypeOf<{
                a1?: number;
                a2?: number;
                b1?: number;
                b2?: number;
                c1?: number;
                c2?: number;
                d1?: number;
                d2?: number;
                e1?: number;
                e2?: number;
                f1?: number;
                f2?: number;
                g1?: number;
                g2?: number;
                id: number;
            }>();
        });

        test('A choice in a repeated sequence has every key optional', () => {
            const list = x.element(
                'list',
                x.complex({
                    content: x.sequence(
                        [x.choice([x.element('a', x.int()), x.element('b', x.int())])],
                        {
                            maxOccurs: 2,
                        }
                    ),
                })
            );
            expectTypeOf(inferred(list)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { a?: number[]; b?: number[] };
            }>();
        });

        test('An element in two branches of a choice occurs once', () => {
            const pick = x.element(
                'pick',
                x.complex({
                    content: x.choice([
                        x.sequence([x.element('a', x.int()), x.element('b', x.int())]),
                        x.sequence([x.element('a', x.int()), x.element('c', x.int())]),
                    ]),
                })
            );
            expectTypeOf(inferred(pick)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { a: number; b: number; c?: never } | { a: number; c: number; b?: never };
            }>();
        });

        test('An all group flattens like a sequence', () => {
            const project = x.element(
                'project',
                x.complex({
                    content: x.all([
                        x.element('name', x.token()),
                        x.element('url', x.anyUri(), { minOccurs: 0 }),
                    ]),
                })
            );
            expectTypeOf(inferred(project)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { name: string; url?: string };
            }>();
        });

        test('A lazy reference takes the key and value it is annotated with', () => {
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
            expectTypeOf(inferred(tree)).toEqualTypeOf<Tree>();
        });

        test('A lazy reference to a declaration of a known type takes its key and value', () => {
            const leaf = x.element('leaf', x.int(), { key: 'value' });
            const node = x.element(
                'node',
                x.complex({ content: x.sequence([x.lazy(() => leaf)]) })
            );
            expectTypeOf(inferred(node)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { value: number };
            }>();
        });

        test('Particles in an array rather than a tuple give a record', () => {
            const particles: x.Particle[] = [];
            const loose = x.element('loose', x.complex({ content: x.sequence(particles) }));
            expectTypeOf(inferred(loose)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: Record<string, unknown>;
            }>();
        });
    });

    suite('As const literals', () => {
        test('Infers the same type as the builders', () => {
            const order = {
                kind: 'element',
                name: 'order',
                type: {
                    kind: 'complex',
                    attributes: [
                        { kind: 'attribute', name: 'id', type: { kind: 'int' }, use: 'required' },
                    ],
                    content: {
                        kind: 'sequence',
                        particles: [
                            {
                                kind: 'element',
                                name: 'item',
                                type: { kind: 'token', facets: { enumeration: ['a', 'b'] } },
                                maxOccurs: 'unbounded',
                            },
                        ],
                    },
                },
            } as const satisfies x.Element;
            expectTypeOf(inferred(order)).toEqualTypeOf<{
                attributes: { id: number };
                children: { item: ('a' | 'b')[] };
            }>();
        });
    });

    suite('Ordered and mixed content', () => {
        test('Ordered children are entries named by key', () => {
            const list = x.element(
                'list',
                x.complex({
                    ordered: true,
                    content: x.choice(
                        [x.element('a', x.int()), x.element('b', x.string(), { key: 'bee' })],
                        {
                            maxOccurs: 'unbounded',
                        }
                    ),
                })
            );
            expectTypeOf(inferred(list)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: ({ name: 'a'; value: number } | { name: 'bee'; value: string })[];
            }>();
        });

        test('Mixed children have text entries too', () => {
            const paragraph = x.element(
                'p',
                x.complex({ mixed: true, content: x.sequence([x.element('b', x.string())]) })
            );
            expectTypeOf(inferred(paragraph)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: ({ name: '#text'; value: string } | { name: 'b'; value: string })[];
            }>();
        });

        test('A widened flag is either shape', () => {
            const either = x.complex({
                ordered: isKnownAtRuntime(),
                content: x.sequence([x.element('a', x.int())]),
            });
            expectTypeOf(inferred(either)).toEqualTypeOf<{
                attributes: x.NoProperties;
                children: { name: 'a'; value: number }[] | { a: number };
            }>();
        });

        test('Particles that are not tuples give entries of unknown values', () => {
            const particles: readonly x.Particle[] = [x.element('a', x.int())];
            const wide = x.complex({ ordered: true, content: x.sequence(particles) });
            expectTypeOf(inferred(wide).children).toEqualTypeOf<
                { name: string; value: unknown }[]
            >();
        });
    });

    suite('Wildcards', () => {
        test('Elements a wildcard allows are an array of nodes', () => {
            const open = x.element(
                'r',
                x.complex({
                    content: x.sequence([x.element('a', x.int()), x.any({ minOccurs: 0 })]),
                })
            );
            expectTypeOf(inferred(open).children).toEqualTypeOf<{
                a: number;
                // eslint-disable-next-line @typescript-eslint/naming-convention -- The synthetic key under test
                '#any'?: x.XmlNode[];
            }>();
            const required = x.complex({ content: x.sequence([x.any()]) });
            // eslint-disable-next-line @typescript-eslint/naming-convention -- The synthetic key under test
            expectTypeOf(inferred(required).children).toEqualTypeOf<{ '#any': x.XmlNode[] }>();
        });

        test('Types the namespaces in scope of a node as a readonly record', () => {
            expectTypeOf<x.XmlNode['inScopeNamespaces']>().toEqualTypeOf<
                Readonly<Record<string, string>>
            >();
        });

        test('Attributes a wildcard allows are an array', () => {
            const open = x.complex({
                attributes: [x.attribute('id', x.int()), x.anyAttribute({ namespace: ['urn:a'] })],
            });
            expectTypeOf(inferred(open)).toEqualTypeOf<{
                // eslint-disable-next-line @typescript-eslint/naming-convention -- The synthetic key under test
                attributes: { id?: number; '#any'?: x.XmlAttribute[] };
            }>();
        });

        test('An ordered wildcard entry is a node', () => {
            const ordered = x.complex({ ordered: true, content: x.sequence([x.any()]) });
            expectTypeOf(inferred(ordered).children).toEqualTypeOf<
                { name: '#any'; value: x.XmlNode }[]
            >();
        });
    });

    suite('Types an xsi:type may select', () => {
        const shape = x.complex({ name: 'Shape', attributes: [x.attribute('id', x.token())] });
        const circle = x.complex({
            name: 'Circle',
            namespace: 'urn:shapes',
            content: x.sequence([x.element('radius', x.int())]),
        });
        const label = x.complex({
            name: 'Shape',
            namespace: 'urn:other',
            key: 'Label',
            text: x.string(),
        });
        const base = x.complex({ name: 'Base', abstract: true });

        test('An element with types is a union told apart by type', () => {
            const element = x.element('e', shape, { types: () => [circle, label] });
            expectTypeOf(inferred(element)).toEqualTypeOf<
                | ({
                      attributes: x.NoProperties;
                      children: { radius: number };
                  } & { type: 'Circle' })
                | ({ attributes: x.NoProperties; text: string } & { type: 'Label' })
                | ({ attributes: { id?: string } } & { type: 'Shape' })
            >();
            const value = inferred(element);
            // eslint-disable-next-line leyman/no-conditional-in-test -- That `type` narrows the union is under test
            if (value.type === 'Circle') {
                expectTypeOf(value.children).toEqualTypeOf<{ radius: number }>();
            }
        });

        test('An element with an empty list of types still says its type', () => {
            expectTypeOf(inferred(x.element('e', shape, { types: () => [] }))).toEqualTypeOf<
                { attributes: { id?: string } } & { type: 'Shape' }
            >();
        });

        test('An element whose types getter returns a wide list may be read as any type', () => {
            const typed = x.element('e', shape, { types: (): x.Type[] => [circle] });
            const readonlyTyped = x.element('e', shape, {
                types: (): readonly x.Type[] => [circle],
            });
            const complexTyped = x.element('e', shape, {
                types: (): x.ComplexType[] => [circle],
            });
            expectTypeOf(inferred(typed)).toEqualTypeOf<
                | ({
                      attributes: Record<string, unknown>;
                      children?: Record<string, unknown> | { name: string; value: unknown }[];
                      text?: unknown;
                  } & { type: string })
                | ({ attributes: { id?: string } } & { type: 'Shape' })
            >();
            expectTypeOf(inferred(readonlyTyped)).toEqualTypeOf(inferred(typed));
            expectTypeOf(inferred(complexTyped)).toEqualTypeOf(inferred(typed));
            expectTypeOf(inferred(typed).type).toEqualTypeOf<string>();
            const value = inferred(typed);
            // eslint-disable-next-line leyman/no-conditional-in-test -- That a type outside the list compiles is under test
            if (value.type === 'Circle') {
                expectTypeOf(value.attributes).toEqualTypeOf<Record<string, unknown>>();
            }
        });

        test('A type known only as x.ComplexType has a loose value', () => {
            const known: x.ComplexType = circle;
            expectTypeOf(inferred(x.element('e', known))).toEqualTypeOf<{
                attributes: Record<string, unknown>;
                children?: Record<string, unknown> | { name: string; value: unknown }[];
                text?: unknown;
            }>();
        });

        test('A wide list alongside specific types keeps their members', () => {
            const element = x.element('e', shape, {
                types: (): (x.Type | typeof circle)[] => [circle],
            });
            expectTypeOf(inferred(element)).toEqualTypeOf<
                | ({
                      attributes: Record<string, unknown>;
                      children?: Record<string, unknown> | { name: string; value: unknown }[];
                      text?: unknown;
                  } & { type: string })
                | ({ attributes: x.NoProperties; children: { radius: number } } & {
                      type: 'Circle';
                  })
                | ({ attributes: { id?: string } } & { type: 'Shape' })
            >();
        });

        test('An element whose types getter returns a tuple keeps the literal union', () => {
            type Expected =
                | ({ attributes: x.NoProperties; children: { radius: number } } & {
                      type: 'Circle';
                  })
                | ({ attributes: { id?: string } } & { type: 'Shape' });
            const tupleTyped = x.element('e', shape, {
                types: (): [typeof circle] => [circle],
            });
            const readonlyTupleTyped = x.element('e', shape, {
                types: (): readonly [typeof circle] => [circle],
            });
            expectTypeOf(
                inferred(x.element('e', shape, { types: () => [circle] }))
            ).toEqualTypeOf<Expected>();
            expectTypeOf(inferred(tupleTyped)).toEqualTypeOf<Expected>();
            expectTypeOf(inferred(readonlyTupleTyped)).toEqualTypeOf<Expected>();
            const value = inferred(tupleTyped);
            // eslint-disable-next-line leyman/no-conditional-in-test -- That `type` narrows the union is under test
            if (value.type === 'Circle') {
                expectTypeOf(value.children).toEqualTypeOf<{ radius: number }>();
            } else {
                expectTypeOf(value.type).toEqualTypeOf<'Shape'>();
            }
        });

        test('An element without types keeps the value of its type', () => {
            expectTypeOf(inferred(x.element('e', shape))).toEqualTypeOf<{
                attributes: { id?: string };
            }>();
            expectTypeOf(inferred(shape)).toEqualTypeOf<{ attributes: { id?: string } }>();
        });

        test('An abstract declared type is left out of the union', () => {
            expectTypeOf(inferred(x.element('e', base, { types: () => [circle] }))).toEqualTypeOf<
                { attributes: x.NoProperties; children: { radius: number } } & { type: 'Circle' }
            >();
            expectTypeOf(inferred(x.element('e', base, { types: () => [] }))).toBeNever();
        });

        test('An element of an abstract type without types has no value', () => {
            expectTypeOf(inferred(x.element('e', base))).toBeNever();
            expectTypeOf(inferred(x.element('e', base, { nillable: true }))).toEqualTypeOf<null>();
        });

        test('A nillable element with types may be null', () => {
            expectTypeOf(
                inferred(x.element('e', base, { types: () => [circle], nillable: true }))
            ).toEqualTypeOf<
                | ({
                      attributes: x.NoProperties;
                      children: { radius: number };
                  } & { type: 'Circle' })
                | null
            >();
        });

        test('A child with types is the union', () => {
            const parent = x.complex({
                content: x.sequence([
                    x.element('e', shape, { types: () => [circle], maxOccurs: 'unbounded' }),
                ]),
            });
            expectTypeOf(inferred(parent)).toHaveProperty('children');
            expectTypeOf<x.Infer<typeof parent>['children']['e']>().toEqualTypeOf<
                (
                    | ({
                          attributes: x.NoProperties;
                          children: { radius: number };
                      } & { type: 'Circle' })
                    | ({ attributes: { id?: string } } & { type: 'Shape' })
                )[]
            >();
        });

        test('A type annotated with x.ComplexOf takes the key and value it gives', () => {
            interface Group {
                attributes: x.NoProperties;
                children: { item?: Item[] };
            }
            type Item =
                | (Group & { type: 'Group' })
                | ({ attributes: x.NoProperties } & { type: 'Item' });
            const item = x.complex({ name: 'Item' });
            const group = x.complex({
                name: 'Group',
                content: x.sequence([
                    x.element('item', item, {
                        types: (): [x.ComplexOf<'Group', Group>] => [group],
                        minOccurs: 0,
                        maxOccurs: 'unbounded',
                    }),
                ]),
            });
            expectTypeOf(inferred(group)).toEqualTypeOf<Group>();
            expectTypeOf<x.TypedValue<x.ComplexOf<'Other', { text: string }>>>().toEqualTypeOf<
                { text: string } & { type: 'Other' }
            >();
        });

        test('The value type is exported as x.TypedValue', () => {
            expectTypeOf<x.TypedValue<typeof base | typeof shape>>().toEqualTypeOf<
                { attributes: { id?: string } } & { type: 'Shape' }
            >();
        });
    });

    suite('Abstract elements', () => {
        test('An abstract element has no value', () => {
            expectTypeOf(inferred(x.element('a', x.int(), { abstract: true }))).toBeNever();
            expectTypeOf(
                inferred(x.element('a', x.int(), { abstract: false }))
            ).toEqualTypeOf<number>();
            expectTypeOf(
                inferred(x.element('a', x.int(), { abstract: isKnownAtRuntime() }))
            ).toEqualTypeOf<number>();
        });

        test('An abstract child is never present', () => {
            const parent = x.complex({
                content: x.choice(
                    [x.element('head', x.int(), { abstract: true }), x.element('member', x.int())],
                    { maxOccurs: 'unbounded' }
                ),
            });
            expectTypeOf(inferred(parent).children).toEqualTypeOf<{
                head?: never[];
                member?: number[];
            }>();
        });
    });

    suite('Nil, default and fixed', () => {
        test('A nillable element may be null', () => {
            expectTypeOf(inferred(x.element('n', x.int(), { nillable: true }))).toEqualTypeOf<
                number | null
            >();
            expectTypeOf(
                inferred(x.element('n', x.int(), { nillable: isKnownAtRuntime() }))
            ).toEqualTypeOf<number | null>();
            expectTypeOf(
                inferred(x.element('n', x.int(), { nillable: false }))
            ).toEqualTypeOf<number>();
        });

        test('A nillable child may be null', () => {
            const parent = x.complex({
                content: x.sequence([x.element('a', x.int(), { nillable: true })]),
            });
            expectTypeOf(inferred(parent).children).toEqualTypeOf<{ a: number | null }>();
        });

        test('An attribute with a default or fixed value is always present', () => {
            const type = x.complex({
                attributes: [
                    x.attribute('a', x.int(), { default: '1' }),
                    x.attribute('b', x.int(), { fixed: '1' }),
                    x.attribute('c', x.int()),
                ],
            });
            expectTypeOf(inferred(type).attributes).toEqualTypeOf<{
                a: number;
                b: number;
                c?: number;
            }>();
        });
    });
});
