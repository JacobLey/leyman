import { mkdir, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, x } from 'xenever';
import { generate } from 'xenever/xsd';
import * as names from '#test/generated/names.js';
import { loadSchema } from '#test/unit/xsd/helpers.js';

/**
 * Where generated modules are written to be imported: inside the package, so `xenever` resolves to it, and
 * ignored by Git, lint and the formatter.
 */
const tmpDirectory = Path.resolve(import.meta.dirname, '../../tmp');

/**
 * Numbers each import's URL.
 *
 * @returns the next number
 */
const nextImport = ((): (() => number) => {
    let imports = 0;
    return () => {
        imports += 1;
        return imports;
    };
})();

/**
 * Writes generated TypeScript and imports it (Node strips the types), under a URL of its own: a module is
 * evaluated once per URL, and mutation testing runs each test again in the same process for every mutant.
 *
 * @param fileName - written as `dist-test/tmp/<fileName>.ts`
 * @param text - the generated TypeScript
 * @returns the module's exports
 */
const importText = async (fileName: string, text: string): Promise<unknown> => {
    const filePath = Path.join(tmpDirectory, `${fileName}.ts`);
    await mkdir(tmpDirectory, { recursive: true });
    await writeFile(filePath, text);
    return import(`${pathToFileURL(filePath).href}?import=${nextImport()}`);
};

/**
 * Generates TypeScript for an XSD and imports it.
 *
 * @param fileName - written as `dist-test/tmp/<fileName>.ts`
 * @param body - the children of `xs:schema`
 * @returns the module's exports
 */
const importGenerated = async (
    fileName: string,
    body: string
): Promise<Readonly<Record<string, unknown>>> =>
    (await importText(fileName, generate(await loadSchema(body)).text)) as Readonly<
        Record<string, unknown>
    >;

suite('generate', () => {
    test('Names exports after the XSD names, suffixing collisions and reserved words in document order', () => {
        expect(Object.keys(names).toSorted((a, b) => a.localeCompare(b))).to.deep.equal(
            [
                'Catalog',
                'Default',
                'LineItem',
                'LineItem_2',
                'LineItem_3',
                'catalog',
                'class_2',
                'x_2',
            ].toSorted((a, b) => a.localeCompare(b))
        );
    });

    test('Turns XML names into identifiers', async () => {
        const generated = await importGenerated(
            'identifiers',
            ['USState', 'URL', 'purchase-order', 'a.b-c', '_x', '\u{483}a', '\u{E3F}', 'import']
                .map(name => `<xs:element name="${name}" type="xs:string"/>`)
                .join('')
        );
        expect(Object.keys(generated).toSorted((a, b) => a.localeCompare(b))).to.deep.equal(
            ['usState', 'url', 'purchaseOrder', 'abc', '_x', '_\u{483}a', '_', 'import_2'].toSorted(
                (a, b) => a.localeCompare(b)
            )
        );
    });

    test('Keeps any text of the XSD out of the code around it', async () => {
        const hostile = ["*/;globalThis.xeneverTest='run';/*$", '{1}`"\\'].join('');
        const written = hostile.replaceAll('"', '&quot;');
        const body = `<xs:element name="e" type="t:T" default="${written}"/>
            <xs:simpleType name="T"><xs:restriction base="xs:string">
                <xs:enumeration value="${written}"/><xs:enumeration value="a&#10;b"/>
            </xs:restriction></xs:simpleType>
            <xs:complexType name="C"><xs:sequence>
                <xs:any namespace="${written}" processContents="skip"/>
            </xs:sequence></xs:complexType>`;
        const attributes = `targetNamespace="${written}" xmlns:t="${written}"`;
        const set = await loadSchema(body, { attributes });
        const generated = (await importText('hostile', generate(set).text)) as Readonly<
            Record<string, unknown>
        >;
        expect(generated.e).to.deep.equal(set.elements[0]);
        expect([generated.T, generated.C]).to.deep.equal(set.types.map(({ type }) => type));
        expect(globalThis).to.not.have.property('xeneverTest');
    });

    test('Builds names and prefixes called __proto__', async () => {
        const body = `<xs:element name="q" type="xs:QName" default="__proto__:a" xmlns:__proto__="urn:p"/>
            <xs:element name="e"><xs:complexType>
                <xs:attribute name="__proto__" type="xs:string"/>
            </xs:complexType></xs:element>`;
        const generated = await importGenerated('proto', body);
        expect(parse('<q/>', generated.q as never)).to.deep.equal({
            namespace: 'urn:p',
            localName: 'a',
        });
        expect(generate(await loadSchema(body)).text).to.include(
            'attributes: { ["__proto__"]?: string }'
        );
    });

    test('Reads infinite facets from the global Number, whatever the XSD names', async () => {
        const generated = await importGenerated(
            'number',
            `<xs:simpleType name="number"><xs:restriction base="xs:int"/></xs:simpleType>
            <xs:simpleType name="Finite"><xs:restriction base="xs:double">
                <xs:maxExclusive value="INF"/>
            </xs:restriction></xs:simpleType>`
        );
        expect(generated.Finite).to.have.nested.property(
            'facets.maxExclusive',
            Number.POSITIVE_INFINITY
        );
    });

    test('Builds consts that parse', async () => {
        const generated = await importGenerated(
            'parse',
            '<xs:element name="greeting" type="xs:token"/>'
        );
        expect(parse('<greeting> hi </greeting>', generated.greeting as never)).to.equal('hi');
    });

    test('Builds a content model that allows no children', async () => {
        const type = x.complex({ content: x.choice([]) });
        const generated = (await importText(
            'empty',
            generate({ elements: [], types: [{ name: 'Empty', type }] }).text
        )) as Readonly<Record<string, unknown>>;
        expect(generated.Empty).to.deep.equal(type);
    });

    test('Builds wildcards that allow nothing', async () => {
        const generated = await importGenerated(
            'nothing',
            `<xs:element name="closed"><xs:complexType>
                <xs:sequence><xs:any namespace="" minOccurs="0"/></xs:sequence>
                <xs:anyAttribute namespace="" processContents="skip"/>
            </xs:complexType></xs:element>`
        );
        const closed = generated.closed as x.Element;
        expect(parse('<closed/>', closed)).to.deep.equal({ attributes: {}, children: {} });
        expect(() => parse('<closed xmlns:e="urn:e" e:a="1"/>', closed)).to.throw(
            /`e:a` is not declared on `closed`/v
        );
        expect(() => parse('<closed><a/></closed>', closed)).to.throw(
            /^Element `a` is not expected here; expected the end of `closed`/v
        );
    });

    test('Builds the types an xsi:type may select, saying one by its key', async () => {
        const base = x.complex({ name: 'Base', abstract: true });
        const keyed = x.complex({ name: 'Base', namespace: 'urn:other', key: 'Other' });
        const element = x.element('e', base, { types: () => [keyed] });
        const invalid = x.element('never', base);
        const { text } = generate({
            elements: [element, invalid],
            types: [{ name: 'Base', type: base }],
        });
        const generated = (await importText('types', text)) as {
            readonly e: typeof element;
            readonly never: typeof invalid;
        };
        expect(generated.never).to.deep.equal(invalid);
        expect(generated.e.types()).to.deep.equal([keyed]);
        expect(text).to.include(
            'export type E = ({ attributes: x.NoProperties } & { type: "Other" });'
        );
        expect(text).to.include(
            'types: (): [x.ComplexOf<"Other", { attributes: x.NoProperties }>] =>'
        );
        expect(text).to.include('export type Never = never;');
        expect(
            parse(
                '<e xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:o="urn:other" xsi:type="o:Base"/>',
                generated.e
            )
        ).to.deep.equal({ type: 'Other', attributes: {} });
    });

    test('Builds the namespaces a QName default or fixed value uses', async () => {
        const set = await loadSchema(
            `<xs:element name="name" type="xs:QName" default="p:a" xmlns:p="urn:p"/>
            <xs:element name="names" fixed="b p:c" xmlns="urn:d" xmlns:p="urn:p">
                <xs:simpleType><xs:list itemType="xs:QName"/></xs:simpleType>
            </xs:element>`
        );
        const { text } = generate(set);
        expect(text).to.include('{ default: "p:a", namespaces: { p: "urn:p" } }');
        expect(text).to.include('namespaces: { "": "urn:d", p: "urn:p" }');
        const generated = await importGenerated(
            'qname-values',
            `<xs:element name="name" type="xs:QName" default="p:a" xmlns:p="urn:p"/>`
        );
        expect(generated.name).to.deep.equal(set.elements[0]);
        expect(parse('<name xmlns:p="urn:other"/>', generated.name as never)).to.deep.equal({
            namespace: 'urn:p',
            localName: 'a',
        });
    });

    test('Builds identity constraints, a keyref with the key it refers to', async () => {
        const body = `<xs:element name="r"><xs:complexType><xs:sequence>
                <xs:element name="i" maxOccurs="unbounded"><xs:complexType>
                    <xs:attribute name="id" type="xs:int"/><xs:attribute name="ref" type="xs:int"/>
                </xs:complexType></xs:element>
            </xs:sequence></xs:complexType>
            <xs:key name="k"><xs:selector xpath="i"/><xs:field xpath="@id"/></xs:key>
            <xs:keyref name="kr" refer="k"><xs:selector xpath="i"/><xs:field xpath="@ref"/></xs:keyref>
        </xs:element>`;
        const [set, generated] = await Promise.all([
            loadSchema(body),
            importGenerated('identity', body),
        ]);
        expect(generated.r).to.deep.equal(set.elements[0]);
        expect(() => parse('<r><i id="1"/><i id="3" ref="2"/></r>', generated.r as never)).to.throw(
            /^Element `i` has values \("2"\) that match nothing of `k`/v
        );
    });

    test('Declares the types of list items and union members before the types using them', async () => {
        const item = '<xs:simpleType name="I"><xs:restriction base="xs:token"/></xs:simpleType>';
        for (const [fileName, using, code] of [
            [
                'used-item',
                '<xs:simpleType name="T"><xs:list itemType="I"/></xs:simpleType>',
                'x.list(I)',
            ],
            [
                'used-member',
                '<xs:simpleType name="T"><xs:union memberTypes="I xs:int"/></xs:simpleType>',
                'x.union([I, x.int()])',
            ],
            [
                'used-element',
                '<xs:complexType name="T"><xs:sequence><xs:element name="i" type="I"/></xs:sequence></xs:complexType>',
                'x.element("i", I)',
            ],
        ] as const) {
            const body = `${using}${item}`;
            const [set, generated] = await Promise.all([
                loadSchema(body),
                importGenerated(fileName, body),
            ]);
            expect([generated.T, generated.I]).to.deep.equal(set.types.map(({ type }) => type));
            expect(generate(set).text).to.include(code);
        }
    });

    test('Prints the type of each value', async () => {
        const { text } = generate(
            await loadSchema(
                `<xs:element name="r"><xs:complexType><xs:sequence>
                    <xs:choice>
                        <xs:element name="p" type="xs:int"/>
                        <xs:sequence><xs:element name="p" type="xs:int"/></xs:sequence>
                    </xs:choice>
                    <xs:sequence maxOccurs="2"><xs:element name="q" type="xs:int"/></xs:sequence>
                    <xs:element name="s" type="xs:int"/>
                    <xs:element name="s" type="xs:int"/>
                    <xs:choice maxOccurs="2"><xs:element name="a" type="xs:int"/><xs:element name="b" type="xs:int"/></xs:choice>
                </xs:sequence></xs:complexType></xs:element>
                <xs:simpleType name="F"><xs:restriction base="xs:float"><xs:maxInclusive value="NaN"/></xs:restriction></xs:simpleType>
                <xs:simpleType name="B"><xs:restriction base="xs:base64Binary"><xs:enumeration value="AA=="/></xs:restriction></xs:simpleType>
                <xs:element name="nested"><xs:complexType><xs:choice>
                    <xs:sequence>
                        <xs:choice><xs:element name="a" type="xs:int"/><xs:element name="b" type="xs:int"/></xs:choice>
                        <xs:element name="c" type="xs:int"/>
                    </xs:sequence>
                    <xs:element name="d" type="xs:int"/>
                </xs:choice></xs:complexType></xs:element>`
            )
        );
        expect(text).to.include(
            'children: { p: number; q: number[]; s: number[]; a?: number[]; b?: number[] }'
        );
        expect(text).to.include('x.float({ maxInclusive: Number.NaN })');
        expect(text).to.include('export type B = string;');
        expect(text).to.include(
            'children: { a: number; b?: never; c: number; d?: never } | { a?: never; b: number; c: number; d?: never } | { a?: never; b?: never; c?: never; d: number } };'
        );
    });

    test('Prints anonymous restrictions with no facets with empty facets, which keep them unnamed', async () => {
        const body = (base: string): string =>
            `<xs:element name="${base}"><xs:simpleType><xs:restriction base="xs:${base}"/></xs:simpleType></xs:element>`;
        const schema = `${body('string')}${body('integer')}`;
        const { text } = generate(await loadSchema(schema));
        expect(text).to.include('x.element("string", x.string({}))');
        expect(text).to.include('x.element("integer", x.integer({}))');
        const { text: bigint } = generate(await loadSchema(schema, { bigint: true }));
        expect(bigint).to.include(
            'x.element("integer", { ...x.integer({ bigint: true }), facets: {} })'
        );
    });

    test('Prints the types an element of xs:anyType and its wildcard may be given, unannotated', async () => {
        const { text } = generate(
            await loadSchema('<xs:element name="a"/><xs:complexType name="C"/>')
        );
        expect(text).to.include(
            'types: (): x.Type[] => [C], anyType: (): x.ComplexType => AnyType, minOccurs: 0'
        );
        expect(text).to.include('x.element("a", AnyType, { types: (): x.Type[] => [C] })');
        expect(text).to.include('{ name: "#any"; value: x.XmlNode }');
    });

    test('Names an anonymous complex type that contains itself through a group', async () => {
        const set = await loadSchema(
            `<xs:group name="G"><xs:sequence>
                <xs:element name="e" minOccurs="0"><xs:complexType><xs:group ref="G"/></xs:complexType></xs:element>
            </xs:sequence></xs:group>
            <xs:element name="root"><xs:complexType><xs:group ref="G"/></xs:complexType></xs:element>`
        );
        const { text } = generate(set);
        expect(text).to.include(
            'export interface EType { attributes: x.NoProperties; children: { e?: EType } }'
        );
        expect(text).to.include('export const EType: x.ComplexOf<never, EType> = x.complex(');
        expect(text).to.include('children: { e?: EType } };\nexport const root');
    });

    suite('What is used in more than one place', () => {
        const count = (text: string, part: string): number => text.split(part).length - 1;

        test('Is the anonymous type of a global element, which others refer to', async () => {
            const { text } = generate(
                await loadSchema(
                    `<xs:element name="item"><xs:complexType>
                        <xs:sequence><xs:element name="price" type="xs:int"/></xs:sequence>
                    </xs:complexType></xs:element>
                    <xs:element name="list"><xs:complexType><xs:sequence>
                        <xs:element ref="item" minOccurs="0" maxOccurs="unbounded"/>
                    </xs:sequence></xs:complexType></xs:element>
                    <xs:element name="pair"><xs:complexType><xs:sequence>
                        <xs:element ref="item"/>
                    </xs:sequence></xs:complexType></xs:element>`
                )
            );
            expect(count(text, 'x.element("price"')).to.equal(1);
            expect(text).to.include('export type Item = ItemType;');
            expect(text).to.include('children: { item?: ItemType[] }');
            expect(text).to.include(
                'x.element("item", ItemType, { minOccurs: 0, maxOccurs: "unbounded" })'
            );
        });

        test('Is an anonymous simple type, but not a built-in one', async () => {
            const { text } = generate(
                await loadSchema(
                    `<xs:attribute name="size"><xs:simpleType><xs:restriction base="xs:token">
                        <xs:enumeration value="S"/><xs:enumeration value="L"/>
                    </xs:restriction></xs:simpleType></xs:attribute>
                    ${['A', 'B']
                        .map(
                            name => `<xs:complexType name="${name}">
                                <xs:attribute ref="size"/><xs:attribute name="n" type="xs:int"/>
                            </xs:complexType>`
                        )
                        .join('')}`
                )
            );
            expect(count(text, 'x.token({ enumeration: ["S", "L"] })')).to.equal(1);
            expect(text).to.include('export type SizeType = "S" | "L";');
            expect(count(text, 'attributes: { size?: SizeType; n?: number }')).to.equal(2);
        });

        test('Is the list of types derived from one, and the value of an element of it', async () => {
            const { text } = generate(
                await loadSchema(
                    `<xs:complexType name="Base" abstract="true"/>
                    <xs:complexType name="Derived"><xs:complexContent>
                        <xs:extension base="Base"/>
                    </xs:complexContent></xs:complexType>
                    <xs:element name="one" type="Base"/><xs:element name="two" type="Base"/>`
                )
            );
            expect(text).to.include(
                'const derivedFromBase = (): [x.ComplexOf<"Derived", Derived>] => [Derived];'
            );
            expect(text).to.include('export type AnyBase = (Derived & { type: "Derived" });');
            expect(text).to.include(
                'export const Base: x.ComplexOf<"Base", Base> & { readonly abstract: true } = '
            );
            expect(text).to.include('export type Two = AnyBase;');
            expect(text).to.include('x.element("two", Base, { types: derivedFromBase })');
        });

        test('Is what wildcards of the same namespaces validate against', async () => {
            const wildcards = `<xs:sequence><xs:any namespace="##targetNamespace"/></xs:sequence>
                <xs:anyAttribute namespace="##targetNamespace"/>`;
            const { text } = generate(
                await loadSchema(
                    `<xs:element name="e" type="A"/><xs:attribute name="a" type="xs:int"/>
                    <xs:complexType name="A">${wildcards}</xs:complexType>
                    <xs:complexType name="B">${wildcards}</xs:complexType>
                    <xs:complexType name="C"><xs:sequence><xs:any namespace="##local"/></xs:sequence></xs:complexType>`,
                    { attributes: 'targetNamespace="urn:t" xmlns="urn:t"' }
                )
            );
            expect(text).to.include('const namedTypes = (): x.Type[] => [A, B, C];');
            expect(text).to.include('const elementDeclarations = (): x.Element[] => [e];');
            expect(text).to.include(
                'const attributeDeclarations = (): x.Attribute[] => [x.attribute("a", x.int(), { namespace: "urn:t" })];'
            );
            expect(count(text, 'declarations: elementDeclarations')).to.equal(2);
            expect(count(text, 'declarations: attributeDeclarations')).to.equal(2);
            expect(text).to.include('declarations: (): x.Element[] => [], types: namedTypes');
        });
    });

    test('Leaves a choice of many combinations as optional keys', async () => {
        const choices = (total: number): string =>
            Array.from(
                { length: total },
                (_, i) =>
                    `<xs:choice><xs:element name="a${i}" type="xs:int"/><xs:element name="b${i}" type="xs:int"/></xs:choice>`
            ).join('');
        const { text } = generate(
            await loadSchema(
                `<xs:complexType name="Few"><xs:sequence>${choices(6)}</xs:sequence></xs:complexType>
                <xs:complexType name="Many"><xs:sequence>${choices(7)}</xs:sequence></xs:complexType>`
            )
        );
        const [few, many] = ['Few', 'Many'].map(
            name => text.split(`export interface ${name} `)[1]!.split('\n', 1)[0]!
        );
        expect(few!.split(' | ')).to.have.lengthOf(64);
        const keys = Array.from({ length: 7 }, (_, i) => `a${i}?: number; b${i}?: number`);
        expect(many).to.equal(`{ attributes: x.NoProperties; children: { ${keys.join('; ')} } }`);
    });

    test('Generates a schema whose types nest deeper than the call stack', async () => {
        const depth = 1500;
        const types = Array.from(
            { length: depth },
            (_, i) =>
                `<xs:complexType name="T${i}"><xs:sequence><xs:element name="e" type="T${i + 1}"/></xs:sequence></xs:complexType>`
        );
        const { text } = generate(
            await loadSchema(
                `${types.join('')}<xs:complexType name="T${depth}"/><xs:element name="r" type="T0"/>`
            )
        );
        expect(text.indexOf('export const T1499')).to.be.lessThan(text.indexOf('export const T0:'));
    });
});
