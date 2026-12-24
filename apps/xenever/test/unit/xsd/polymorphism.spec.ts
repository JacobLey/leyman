import type { x } from 'xenever';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, XeneverUnsupportedError, XeneverValidationError } from 'xenever';
import { expectSchemaError, loadFiles, loadSchema, mainPath, schema } from './helpers.js';

const tns = 'targetNamespace="urn:t" xmlns:t="urn:t"';
const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

/**
 * Defines a complex type, empty or derived from another without adding anything.
 *
 * @param name - its name
 * @param base - the type it derives from, as `extension:Base` or `restriction:Base`
 * @param attributes - more attributes of `xs:complexType`
 * @returns the `xs:complexType`
 */
const type = (name: string, base?: string, attributes = ''): string => {
    if (base === undefined) {
        return `<xs:complexType name="${name}" ${attributes}/>`;
    }
    const [method, baseName] = base.split(':', 2) as [string, string];
    return `<xs:complexType name="${name}" ${attributes}><xs:complexContent><xs:${method} base="t:${baseName}"/></xs:complexContent></xs:complexType>`;
};

/**
 * Names the types an `xsi:type` may select for an element.
 *
 * @param element - an element declaration
 * @returns their names, `null` when it has no `types`
 */
const typesOf = (element: x.Element): readonly (string | undefined)[] | null =>
    element.types?.().map(({ name }) => name) ?? null;

suite('loadXsd polymorphism', () => {
    suite('Named and abstract types', () => {
        test('Names each global complex type, with its target namespace', async () => {
            const { types, elements } = await loadSchema(
                `${type('Base')}<xs:element name="e"><xs:complexType/></xs:element>`,
                { attributes: tns }
            );
            expect(types[0]!.type).to.deep.equal({
                kind: 'complex',
                name: 'Base',
                namespace: 'urn:t',
            });
            expect(elements[0]!.type).to.deep.equal({ kind: 'complex' });
        });

        test('Names a type without a target namespace by its local name only', async () => {
            const { types } = await loadSchema('<xs:complexType name="Base"/>');
            expect(types[0]!.type).to.deep.equal({ kind: 'complex', name: 'Base' });
        });

        test('Marks an abstract type', async () => {
            const { types } = await loadSchema(
                `${type('Base', undefined, 'abstract="true"')}
                <xs:complexType name="Text" abstract="1"><xs:simpleContent><xs:extension base="xs:string"/></xs:simpleContent></xs:complexType>
                ${type('Derived', 'extension:Base', 'abstract="true"')}
                ${type('Concrete', 'extension:Base', 'abstract="false"')}`,
                { attributes: tns }
            );
            expect(types.map(named => (named.type as x.ComplexType).abstract)).to.deep.equal([
                true,
                true,
                true,
                undefined,
            ]);
            expect(types[1]!.type).to.deep.equal({
                kind: 'complex',
                name: 'Text',
                namespace: 'urn:t',
                abstract: true,
                text: { kind: 'string' },
            });
        });
    });

    suite('Types an xsi:type may select for an element of a simple type', () => {
        const simple = (name: string, base: string, facets = ''): string =>
            `<xs:simpleType name="${name}"><xs:restriction base="${base}">${facets}</xs:restriction></xs:simpleType>`;
        const family = `${simple('Code', 'xs:token', '<xs:maxLength value="4"/>')}
            ${simple('Short', 't:Code', '<xs:length value="2"/>')}
            <xs:simpleType name="Codes"><xs:list itemType="t:Code"/></xs:simpleType>
            <xs:simpleType name="Either"><xs:union memberTypes="t:Code xs:int"/></xs:simpleType>
            <xs:complexType name="Tagged"><xs:simpleContent><xs:extension base="t:Code">
                <xs:attribute name="tag" type="xs:token"/>
            </xs:extension></xs:simpleContent></xs:complexType>`;

        test('Names each global simple type, but not what restricts it', async () => {
            const { types } = await loadSchema(
                `${family}<xs:simpleType name="Same"><xs:restriction base="t:Code"/></xs:simpleType>
                <xs:element name="e"><xs:simpleType><xs:restriction base="t:Code"/></xs:simpleType></xs:element>`,
                { attributes: tns }
            );
            expect(types.map(named => [named.type.name, named.type.namespace])).to.deep.equal([
                ['Code', 'urn:t'],
                ['Short', 'urn:t'],
                ['Codes', 'urn:t'],
                ['Either', 'urn:t'],
                ['Tagged', 'urn:t'],
                ['Same', 'urn:t'],
            ]);
            expect(types[5]!.type).to.deep.equal({
                kind: 'token',
                facets: { maxLength: 4 },
                name: 'Same',
                namespace: 'urn:t',
            });
        });

        test('Lists the named types derived from its type, through a union or by extension too', async () => {
            const { elements } = await loadSchema(
                `${family}<xs:element name="token" type="xs:token"/>
                <xs:element name="code" type="t:Code"/>
                <xs:element name="int" type="xs:int"/>
                <xs:element name="date" type="xs:date"/>
                <xs:element name="either" type="t:Either"/>`,
                { attributes: tns }
            );
            expect(elements.map(element => typesOf(element))).to.deep.equal([
                ['Code', 'Short', 'Tagged'],
                ['Short', 'Tagged'],
                null,
                null,
                // Its member, and what derives from that
                ['Code', 'Short', 'Tagged'],
            ]);
        });

        test('Blocks the types derived by a method its block lists', async () => {
            const { elements } = await loadSchema(
                `${family}<xs:element name="a" type="xs:token" block="restriction"/>
                <xs:element name="b" type="xs:date" block="#all"/>
                <xs:element name="c" type="xs:token" block="extension"/>
                <xs:complexType name="Extended"><xs:simpleContent><xs:extension base="xs:token"/></xs:simpleContent></xs:complexType>`,
                { attributes: tns }
            );
            // `Tagged` extends a restriction of `xs:token`, so it derives by both.
            expect(
                elements.map(element => [typesOf(element), element.blockBuiltins])
            ).to.deep.equal([
                [['Extended'], true],
                [null, undefined],
                [['Code', 'Short'], undefined],
            ]);
            const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
            expect(() =>
                parse(
                    `<t:a xmlns:t="urn:t" ${xsi} ${xs} xsi:type="xs:NCName">a</t:a>`,
                    elements[0]!
                )
            ).to.throw(XeneverValidationError, /which is not a type `t:a` may have/v);
            expect(
                parse(
                    `<t:c xmlns:t="urn:t" ${xsi} ${xs} xsi:type="xs:NCName">a</t:c>`,
                    elements[2]!
                )
            ).to.equal('a');
        });

        test('Validates an element as a named simple type, reading it as its own', async () => {
            const { elements } = await loadSchema(
                `${family}<xs:element name="e" type="xs:token"/>`,
                { attributes: tns }
            );
            const document = (text: string): string =>
                `<t:e xmlns:t="urn:t" ${xsi} xsi:type="t:Short">${text}</t:e>`;
            expect(parse(document(' ab '), elements[0]!)).to.equal('ab');
            expect(() => parse(document('abc'), elements[0]!)).to.throw(XeneverValidationError);
        });
    });

    suite('Anonymous restrictions with no facets', () => {
        const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
        const anonymous = '<xs:simpleType><xs:restriction base="xs:string"/></xs:simpleType>';

        test('Are types of their own, which no xsi:type names', async () => {
            const { elements, types } = await loadSchema(
                `<xs:element name="e">${anonymous}</xs:element>
                <xs:element name="u"><xs:simpleType><xs:union memberTypes="xs:int">${anonymous}</xs:union></xs:simpleType></xs:element>
                <xs:simpleType name="Named"><xs:restriction base="xs:string"/></xs:simpleType>
                <xs:element name="n" type="t:Named"/>
                <xs:simpleType name="Ints"><xs:list itemType="xs:int"/></xs:simpleType>
                <xs:element name="l"><xs:simpleType><xs:restriction base="t:Ints"/></xs:simpleType></xs:element>`,
                { attributes: tns }
            );
            const [e, u, n, l] = elements;
            expect(e!.type).to.deep.equal({ kind: 'string', facets: {} });
            // A list has no name without one, so needs no facets to be anonymous.
            expect(l!.type).to.deep.equal({ kind: 'list', item: { kind: 'int' } });
            expect(types[0]!.type).to.deep.equal({
                kind: 'string',
                name: 'Named',
                namespace: 'urn:t',
            });
            const document = (name: string, xsiType: string): string =>
                `<t:${name} xmlns:t="urn:t" ${xsi} ${xs} xsi:type="${xsiType}">1</t:${name}>`;
            expect(parse(`<t:e xmlns:t="urn:t">a</t:e>`, e!)).to.equal('a');
            for (const xsiType of ['xs:string', 'xs:token']) {
                expect(() => parse(document('e', xsiType), e!)).to.throw(
                    XeneverValidationError,
                    /which is not a type `t:e` may have/v
                );
                // Not derived from the union's anonymous member, which is no `xs:string`.
                expect(() => parse(document('u', xsiType), u!)).to.throw(
                    XeneverValidationError,
                    /which is not a type `t:u` may have/v
                );
            }
            expect(parse(document('u', 'xs:int'), u!)).to.equal(1);
            expect(parse(document('n', 't:Named'), n!)).to.equal('1');
            expect(() => parse(document('n', 'xs:string'), n!)).to.throw(
                XeneverValidationError,
                /which is not a type `t:n` may have/v
            );
        });
    });

    suite('Types an xsi:type may select', () => {
        const family = `${type('Later', 'extension:Derived')}
            ${type('Base')}
            ${type('Derived', 'extension:Base')}
            ${type('Narrow', 'restriction:Derived')}
            ${type('Hidden', 'extension:Base', 'abstract="true"')}
            ${type('Shown', 'restriction:Hidden')}
            ${type('Other')}`;

        test('Lists the types derived from the type of an element, in document order, but abstract ones', async () => {
            const { elements } = await loadSchema(
                `<xs:element name="e" type="t:Base"/>${family}<xs:element name="d" type="t:Derived"/>`,
                { attributes: tns }
            );
            expect(typesOf(elements[0]!)).to.deep.equal(['Later', 'Derived', 'Narrow', 'Shown']);
            expect(typesOf(elements[1]!)).to.deep.equal(['Later', 'Narrow']);
        });

        test('Gives no types to an element whose type nothing derives from', async () => {
            const { elements } = await loadSchema(
                `${family}
                <xs:element name="other" type="t:Other"/>
                <xs:element name="later" type="t:Later"/>
                <xs:element name="text" type="xs:string"/>
                <xs:element name="anonymous"><xs:complexType/></xs:element>`,
                { attributes: tns }
            );
            expect(elements.map(element => typesOf(element))).to.deep.equal([
                null,
                null,
                null,
                null,
            ]);
        });

        test('Lists every named type that is not abstract for an element of xs:anyType', async () => {
            const { elements } = await loadSchema(
                `${family}<xs:simpleType name="Code"><xs:restriction base="xs:token"/></xs:simpleType>
                <xs:complexType name="Extended"><xs:complexContent><xs:extension base="xs:anyType"/></xs:complexContent></xs:complexType>
                <xs:element name="anything"/>
                <xs:element name="blocked" type="xs:anyType" block="restriction"/>`,
                { attributes: tns }
            );
            expect(
                elements.map(element => [typesOf(element), element.blockBuiltins])
            ).to.deep.equal([
                [
                    ['Later', 'Base', 'Derived', 'Narrow', 'Shown', 'Other', 'Code', 'Extended'],
                    undefined,
                ],
                [['Extended'], true],
            ]);
        });

        suite('unsafeIgnoreDerivedTypes', () => {
            const ignoring = async (): Promise<x.Element> => {
                const { elements } = await loadSchema(
                    `<xs:element name="e" type="t:Base"/>${family}`,
                    { attributes: tns, unsafeIgnoreDerivedTypes: true }
                );
                return elements[0]!;
            };

            test('Gives no element types, so values have no type', async () => {
                const element = await ignoring();
                expect(typesOf(element)).to.equal(null);
                expect(parse('<t:e xmlns:t="urn:t"/>', element)).to.deep.equal({ attributes: {} });
            });

            test('Lets an xsi:type name only the declared type', async () => {
                const element = await ignoring();
                const document = (name: string): string =>
                    `<t:e ${xsi} xmlns:t="urn:t" xsi:type="t:${name}"/>`;
                expect(parse(document('Base'), element)).to.deep.equal({ attributes: {} });
                expect(() => parse(document('Derived'), element)).to.throw(
                    XeneverValidationError,
                    /^`xsi:type` names `Derived` in `urn:t`, which is not a type `t:e` may have/v
                );
            });

            test('Keeps the names of types', async () => {
                const { types } = await loadSchema(type('Base'), {
                    attributes: tns,
                    unsafeIgnoreDerivedTypes: true,
                });
                expect(types[0]!.type).to.deep.equal({
                    kind: 'complex',
                    name: 'Base',
                    namespace: 'urn:t',
                });
            });
        });

        test('Leaves out types derived by a method the element blocks', async () => {
            const { elements } = await loadSchema(
                `${family}
                <xs:element name="a" type="t:Base" block="restriction"/>
                <xs:element name="b" type="t:Base" block="extension"/>
                <xs:element name="c" type="t:Base" block="#all"/>
                <xs:element name="d" type="t:Derived" block="extension substitution"/>`,
                { attributes: tns }
            );
            expect(elements.map(element => typesOf(element))).to.deep.equal([
                ['Later', 'Derived'],
                null,
                null,
                ['Narrow'],
            ]);
        });

        test('Leaves out types derived by a method the type of the element blocks, but not one a type between them does', async () => {
            const blocking = family
                .replace('name="Base" ', 'name="Base" block="restriction"')
                .replace('name="Derived" ', 'name="Derived" block="extension"');
            const { elements } = await loadSchema(
                `${blocking}<xs:element name="e" type="t:Base"/><xs:element name="d" type="t:Derived"/>`,
                { attributes: tns }
            );
            expect(typesOf(elements[0]!)).to.deep.equal(['Later', 'Derived']);
            expect(typesOf(elements[1]!)).to.deep.equal(['Narrow']);
        });

        test('Takes the block of elements and types from blockDefault', async () => {
            const { elements } = await loadSchema(
                `${family}<xs:element name="e" type="t:Base"/><xs:element name="open" type="t:Base" block=""/>`,
                { attributes: `${tns} blockDefault="extension substitution"` }
            );
            expect(typesOf(elements[0]!)).to.equal(null);
            // The type's own block still comes from the default.
            expect(typesOf(elements[1]!)).to.equal(null);
        });

        test('Gives a local element its own block, and a reference that of its declaration', async () => {
            const { elements } = await loadSchema(
                `${family}
                <xs:element name="global" type="t:Base" block="extension"/>
                <xs:element name="root"><xs:complexType><xs:sequence>
                    <xs:element name="open" type="t:Derived"/>
                    <xs:element name="closed" type="t:Derived" block="restriction"/>
                    <xs:element ref="t:global" minOccurs="0"/>
                </xs:sequence></xs:complexType></xs:element>`,
                { attributes: tns }
            );
            const [open, closed, reference] = (elements[1]!.type as x.ComplexType).content!
                .particles as x.Element[];
            expect(typesOf(open!)).to.deep.equal(['Later', 'Narrow']);
            expect(typesOf(closed!)).to.deep.equal(['Later']);
            expect(typesOf(reference!)).to.equal(null);
        });

        test('Shares one getter among declarations of one type and block, so one name may be declared twice', async () => {
            const { elements } = await loadSchema(
                `${family}
                <xs:element name="global" type="t:Base"/>
                <xs:element name="root"><xs:complexType><xs:sequence>
                    <xs:element name="item" type="t:Base"/>
                    <xs:element ref="t:global" maxOccurs="2"/>
                    <xs:element name="item" type="t:Base"/>
                    <xs:element ref="t:global"/>
                </xs:sequence></xs:complexType></xs:element>`,
                { attributes: tns }
            );
            const [first, copy, second, global] = (elements[1]!.type as x.ComplexType).content!
                .particles as x.Element[];
            expect(first!.types).to.equal(second!.types);
            expect(copy!.types).to.equal(global!.types);
            expect(global).to.equal(elements[0]);
            expect(
                parse(
                    `<t:root ${xsi} xmlns:t="urn:t"><item xsi:type="t:Derived"/><t:global/><item/><t:global/></t:root>`,
                    elements[1]!
                )
            ).to.deep.equal({
                attributes: {},
                children: {
                    item: [
                        { type: 'Derived', attributes: {} },
                        { type: 'Base', attributes: {} },
                    ],
                    global: [
                        { type: 'Base', attributes: {} },
                        { type: 'Base', attributes: {} },
                    ],
                },
            });
        });

        test('Follows a type with simple content to the types that restrict it', async () => {
            const { elements } = await loadSchema(
                `<xs:complexType name="Money"><xs:simpleContent><xs:extension base="xs:decimal">
                    <xs:attribute name="currency" type="xs:string"/>
                </xs:extension></xs:simpleContent></xs:complexType>
                <xs:complexType name="Small"><xs:simpleContent><xs:restriction base="t:Money">
                    <xs:maxInclusive value="10"/>
                </xs:restriction></xs:simpleContent></xs:complexType>
                <xs:element name="price" type="t:Money" default="1.50"/>`,
                { attributes: tns }
            );
            const [price] = elements;
            expect(typesOf(price!)).to.deep.equal(['Small']);
            const document = (text: string): string =>
                `<t:price ${xsi} xmlns:t="urn:t" xsi:type="t:Small">${text}</t:price>`;
            expect(parse(document('2.50'), price!)).to.deep.equal({
                type: 'Small',
                attributes: {},
                text: '2.5',
            });
            expect(parse(document(''), price!)).to.include({ type: 'Small', text: '1.5' });
            expect(() => parse(document('11'), price!)).to.throw(XeneverValidationError);
        });

        test('Compares a fixed value, and fills in an empty element, as the type selected reads it', async () => {
            const { elements } = await loadSchema(
                `<xs:complexType name="T1"><xs:simpleContent><xs:extension base="xs:decimal"/></xs:simpleContent></xs:complexType>
                <xs:complexType name="T2"><xs:simpleContent><xs:restriction base="t:T1">
                    <xs:simpleType><xs:restriction base="xs:integer"/></xs:simpleType>
                </xs:restriction></xs:simpleContent></xs:complexType>
                <xs:element name="v" type="t:T1" fixed="1"/>`,
                { attributes: tns }
            );
            const [v] = elements;
            const document = (text: string): string =>
                `<t:v ${xsi} xmlns:t="urn:t" xsi:type="t:T2">${text}</t:v>`;
            expect(parse(document('1'), v!)).to.deep.equal({
                type: 'T2',
                attributes: {},
                text: 1,
            });
            expect(parse(document(''), v!)).to.include({ type: 'T2', text: 1 });
            expect(() => parse(document('2'), v!)).to.throw(
                XeneverValidationError,
                /^Element `t:v` must be "1"/v
            );
        });

        test('Lets a recursive type be selected where its base is declared', async () => {
            const { elements } = await loadSchema(
                `<xs:element name="node" type="t:Node"/>
                ${type('Node')}
                <xs:complexType name="Tree"><xs:complexContent><xs:extension base="t:Node">
                    <xs:sequence><xs:element name="child" type="t:Node" minOccurs="0" maxOccurs="unbounded"/></xs:sequence>
                </xs:extension></xs:complexContent></xs:complexType>`,
                { attributes: tns }
            );
            expect(
                parse(
                    `<t:node ${xsi} xmlns:t="urn:t" xsi:type="t:Tree"><child xsi:type="t:Tree"><child/></child></t:node>`,
                    elements[0]!
                )
            ).to.deep.equal({
                type: 'Tree',
                attributes: {},
                children: {
                    child: [
                        {
                            type: 'Tree',
                            attributes: {},
                            children: { child: [{ type: 'Node', attributes: {} }] },
                        },
                    ],
                },
            });
        });

        test('Needs an xsi:type for an element of an abstract type', async () => {
            const { elements } = await loadSchema(
                `${type('Base', undefined, 'abstract="true"')}${type('Derived', 'extension:Base')}
                <xs:element name="e" type="t:Base"/>
                ${type('Alone', undefined, 'abstract="true"')}<xs:element name="never" type="t:Alone"/>`,
                { attributes: tns }
            );
            const [element, never] = elements;
            expect(
                parse(`<t:e ${xsi} xmlns:t="urn:t" xsi:type="t:Derived"/>`, element!)
            ).to.deep.equal({ type: 'Derived', attributes: {} });
            expect(() => parse('<t:e xmlns:t="urn:t"/>', element!)).to.throw(
                XeneverValidationError,
                /^The type of `t:e` is abstract/v
            );
            expect(typesOf(never!)).to.equal(null);
            expect(() => parse('<t:never xmlns:t="urn:t"/>', never!)).to.throw(
                XeneverValidationError,
                /^The type of `t:never` is abstract/v
            );
        });

        test('Validates an element of xs:anyType as the type named, reading it untyped', async () => {
            const { elements } = await loadSchema(
                '<xs:element name="anything"/><xs:complexType name="Empty"/>'
            );
            const xs = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
            expect(
                parse(`<anything ${xsi} ${xs} xsi:type="xs:string">a</anything>`, elements[0]!)
            ).to.deep.equal({ attributes: {}, children: [{ name: '#text', value: 'a' }] });
            expect(() =>
                parse(`<anything ${xsi} xsi:type="Empty">a</anything>`, elements[0]!)
            ).to.throw(XeneverValidationError, /must be empty/v);
        });

        test('Reports types of one element whose names differ only by namespace as a limit', async () => {
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema(
                        `<xs:import namespace="urn:o" schemaLocation="other.xsd"/>
                        ${type('Base')}${type('Derived', 'extension:Base')}
                        <xs:element name="e" type="t:Base"/>`,
                        tns
                    ),
                    '/schemas/other.xsd': schema(
                        `<xs:import namespace="urn:t" schemaLocation="main.xsd"/>
                        ${type('Derived', 'restriction:Base')}`,
                        'targetNamespace="urn:o" xmlns:t="urn:t"'
                    ),
                }),
                XeneverUnsupportedError,
                /^Type key `Derived` is used by two types of one element.*no way to give them separate keys/v,
                { filePath: '/schemas/other.xsd', line: 2 }
            );
        });
    });
});
