import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import {
    parse,
    XeneverError,
    XeneverInvalidSchemaError,
    XeneverLoadError,
    XeneverOptionError,
    XeneverUnsupportedError,
    XeneverValidationError,
} from 'xenever';
import { loadXsd } from 'xenever/xsd';
import { expectSchemaError, loadFiles, loadSchema, mainPath, schema } from './helpers.js';

const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';
const xsdNamespace = 'http://www.w3.org/2001/XMLSchema';

suite('loadXsd files', () => {
    suite('From the file system', () => {
        test('Loads a Maven POM slice and parses a POM', async () => {
            const pomSchema = await loadXsd('test/data/pom/maven-4.0.0.xsd');
            const [project] = pomSchema.elements;
            expect(pomSchema.types.map(({ name }) => name)).to.deep.equal([
                'Model',
                'Parent',
                'Dependency',
            ]);
            const pom = parse(await readFile('test/data/pom/pom.xml', 'utf8'), project!);
            const { attributes, children } = pom as {
                readonly attributes: Readonly<Record<string, unknown>>;
                readonly children: Readonly<Record<string, unknown>>;
            };
            expect(attributes).to.deep.equal({});
            expect(children).to.deep.include({
                modelVersion: '4.0.0',
                artifactId: 'app',
                parent: {
                    attributes: {},
                    children: {
                        groupId: 'org.example',
                        artifactId: 'parent',
                        version: '1.0',
                        relativePath: '../pom.xml',
                    },
                },
                dependencies: {
                    attributes: {},
                    children: {
                        dependency: [
                            {
                                attributes: {},
                                children: {
                                    groupId: 'junit',
                                    artifactId: 'junit',
                                    version: '4.13.2',
                                    scope: 'test',
                                },
                            },
                            {
                                attributes: {},
                                children: {
                                    groupId: 'org.slf4j',
                                    artifactId: 'slf4j-api',
                                    type: 'pom',
                                },
                            },
                        ],
                    },
                },
            });
            const { properties } = children as {
                readonly properties: {
                    readonly children: Readonly<Record<string, readonly unknown[]>>;
                };
            };
            expect(
                properties.children['#any']!.map(node => (node as { localName: string }).localName)
            ).to.deep.equal(['java.version', 'encoding']);
        });

        test('Follows includes and imports, circular ones included, each file once', async () => {
            const read: string[] = [];
            const { elements, types } = await loadXsd('test/data/linked/main.xsd', {
                onRead: path => {
                    read.push(Path.relative(process.cwd(), path));
                },
            });
            expect(read).to.deep.equal([
                'test/data/linked/main.xsd',
                'test/data/linked/common.xsd',
                'test/data/linked/other/other.xsd',
            ]);
            expect(elements.map(({ name, namespace }) => [name, namespace])).to.deep.equal([
                ['order', 'urn:main'],
                ['note', 'urn:other'],
            ]);
            expect(types.map(({ name }) => name)).to.deep.equal(['Id']);
            expect(
                parse(
                    '<order xmlns="urn:main"><id> a1 </id><note xmlns="urn:other">b</note></order>',
                    elements[0]!
                )
            ).to.deep.equal({ attributes: {}, children: { id: 'a1', note: 'b' } });
        });

        test('Rejects a missing file', async () => {
            const error = (await expect(loadXsd('test/data/missing.xsd')).to.be.rejectedWith(
                XeneverLoadError,
                /^Could not read the schema \(at .*missing\.xsd\)$/v
            )) as unknown as XeneverLoadError;
            expect(error).to.have.property('cause').that.is.instanceOf(Error);
        });
    });

    suite('Includes and imports', () => {
        test('Resolve relative to the including file, and use the catalog first', async () => {
            const { elements } = await loadFiles(
                {
                    [mainPath]: schema(
                        `<xs:include schemaLocation="parts/a.xsd"/>
                        <xs:import namespace="urn:b" schemaLocation="https://example.com/b.xsd"/>
                        <xs:import namespace="urn:c"/>`,
                        'targetNamespace="urn:t"'
                    ),
                    '/schemas/parts/a.xsd': schema(
                        '<xs:element name="a" type="xs:int"/>',
                        'targetNamespace="urn:t"'
                    ),
                    '/local/b.xsd': schema('<xs:element name="b"/>', 'targetNamespace="urn:b"'),
                    '/local/c.xsd': schema('<xs:element name="c"/>', 'targetNamespace="urn:c"'),
                },
                {
                    catalog: {
                        'https://example.com/b.xsd': '/local/b.xsd',
                        'urn:c': '/local/c.xsd',
                    },
                }
            );
            expect(elements.map(({ name }) => name)).to.deep.equal(['a', 'b', 'c']);
        });

        test('An import without a location or catalog entry only declares the namespace', async () => {
            const { elements } = await loadSchema(
                `<xs:import namespace="urn:x"/><xs:import/>
                <xs:element name="e"><xs:complexType><xs:sequence><xs:any namespace="urn:x"/></xs:sequence></xs:complexType></xs:element>`,
                { attributes: 'targetNamespace="urn:t"' }
            );
            expect(elements).to.have.length(1);
        });

        test('XML Schema and XML namespace imports need no file; the catalog may map xml.xsd', async () => {
            const { elements } = await loadFiles(
                {
                    [mainPath]: schema(
                        `<xs:import namespace="http://www.w3.org/2001/XMLSchema" schemaLocation="https://www.w3.org/2001/XMLSchema.xsd"/>
                        <xs:import namespace="${xmlNamespace}" schemaLocation="xml.xsd"/>
                        <xs:element name="e"><xs:complexType><xs:attribute ref="xml:lang"/></xs:complexType></xs:element>`
                    ),
                    '/xml.xsd': schema(
                        '<xs:attribute name="lang" type="xs:token"/>',
                        `targetNamespace="${xmlNamespace}"`
                    ),
                },
                { catalog: { [xmlNamespace]: '/xml.xsd' } }
            );
            expect(elements[0]!.type).to.deep.equal({
                kind: 'complex',
                attributes: [
                    {
                        kind: 'attribute',
                        name: 'lang',
                        namespace: xmlNamespace,
                        type: { kind: 'token' },
                    },
                ],
            });
        });

        test('A remote location without a catalog entry is a load error', async () => {
            await expect(
                loadSchema('<xs:include schemaLocation="https://example.com/a.xsd"/>')
            ).to.be.rejectedWith(
                XeneverLoadError,
                /^The schema at \/xs:schema\/xs:include in \/schemas\/main\.xsd, line 1 is not a local file; map its location to one with the `catalog` option \(at https:\/\/example\.com\/a\.xsd\)$/v
            );
        });

        test('A relative location with a colon after a slash is a local path', async () => {
            const { elements } = await loadFiles({
                [mainPath]: schema('<xs:include schemaLocation="ab/cd:e.xsd" id="included"/>'),
                '/schemas/ab/cd:e.xsd': schema('<xs:element name="a"/>'),
            });
            expect(elements.map(({ name }) => name)).to.deep.equal(['a']);
        });

        test('An unreadable include names where it is included', async () => {
            await expect(loadSchema('<xs:include schemaLocation="gone.xsd"/>')).to.be.rejectedWith(
                XeneverLoadError,
                /^Could not read the schema, included at \/xs:schema\/xs:include in \/schemas\/main\.xsd, line 1 \(at \/schemas\/gone\.xsd\)$/v
            );
        });

        test('An included file must target the same namespace', async () => {
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema(
                        '<xs:include schemaLocation="a.xsd"/>',
                        'targetNamespace="urn:t"'
                    ),
                    '/schemas/a.xsd': schema('', 'targetNamespace="urn:u"'),
                }),
                XeneverInvalidSchemaError,
                /The included schema targets `urn:u`, not `urn:t`/v,
                { filePath: mainPath, path: '/xs:schema/xs:include', line: 1 }
            );
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema('<xs:include schemaLocation="a.xsd"/>'),
                    '/schemas/a.xsd': schema('', 'targetNamespace="urn:u"'),
                }),
                XeneverInvalidSchemaError,
                /targets `urn:u`, not no namespace/v
            );
        });

        test('A chameleon include is not supported', async () => {
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema(
                        '<xs:include schemaLocation="a.xsd"/>',
                        'targetNamespace="urn:t"'
                    ),
                    '/schemas/a.xsd': schema(''),
                }),
                XeneverUnsupportedError,
                /chameleon include/v
            );
        });

        test('An imported file must target the imported namespace, also when already loaded', async () => {
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema(
                        '<xs:import namespace="urn:a" schemaLocation="a.xsd"/>',
                        'targetNamespace="urn:t"'
                    ),
                    '/schemas/a.xsd': schema(
                        '<xs:import namespace="urn:x" schemaLocation="main.xsd"/>',
                        'targetNamespace="urn:a"'
                    ),
                }),
                XeneverInvalidSchemaError,
                /The imported schema targets `urn:t`, not `urn:x`/v,
                { filePath: '/schemas/a.xsd' }
            );
        });

        test('An imported file without a target namespace targets no namespace', async () => {
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema('<xs:import namespace="urn:a" schemaLocation="a.xsd"/>'),
                    '/schemas/a.xsd': schema(''),
                }),
                XeneverInvalidSchemaError,
                /^The imported schema targets no namespace, not `urn:a`/v
            );
        });

        test('Imports name another namespace than the target, and not an empty one', async () => {
            await expectSchemaError(
                loadSchema('<xs:import namespace="urn:t"/>', {
                    attributes: 'targetNamespace="urn:t"',
                }),
                XeneverInvalidSchemaError,
                /can not import its own target namespace, `urn:t`/v
            );
            await expectSchemaError(
                loadSchema('<xs:import/>'),
                XeneverInvalidSchemaError,
                /its own target namespace, no namespace/v
            );
            await expectSchemaError(
                loadSchema('<xs:import namespace=""/>'),
                XeneverInvalidSchemaError,
                /An imported namespace must not be empty/v
            );
        });

        test('Includes need a location', async () => {
            await expectSchemaError(
                loadSchema('<xs:include/>'),
                XeneverInvalidSchemaError,
                /`xs:include` is missing the attribute `schemaLocation`/v
            );
        });
    });

    suite('Schema documents', () => {
        test('Must be well-formed XML', async () => {
            await expectSchemaError(
                loadFiles({ [mainPath]: '<xs:schema' }),
                XeneverInvalidSchemaError,
                /^Not well-formed XML: Unclosed start tag for element `xs:schema` \(at \/ in /v,
                { filePath: mainPath, line: 1 }
            );
        });

        test('Are decoded by the encoding they declare', async () => {
            const read: string[] = [];
            const text = `<?xml version="1.0" encoding="ISO-8859-1"?>${schema('<xs:element name="civilité" type="xs:string"/>')}`;
            const { elements } = await loadFiles(
                { [mainPath]: Buffer.from(text, 'latin1') },
                {
                    onRead: (_, source) => {
                        read.push(source);
                    },
                }
            );
            expect(elements.map(({ name }) => name)).to.deep.equal(['civilité']);
            expect(read).to.deep.equal([text]);
        });

        test('Must be of the encoding they declare', async () => {
            await expectSchemaError(
                loadFiles({ [mainPath]: Buffer.from(schema('<!-- é -->'), 'latin1') }),
                XeneverInvalidSchemaError,
                /^The document is not valid utf-8 \(at \/ in /v,
                { filePath: mainPath, line: 1, column: 1 }
            );
        });

        test('Have an xs:schema root', async () => {
            await expectSchemaError(
                loadFiles({ [mainPath]: '<schema/>' }),
                XeneverInvalidSchemaError,
                /The root element of an XSD is `xs:schema`/v,
                { path: '/schema' }
            );
            await expectSchemaError(
                loadFiles({
                    [mainPath]: '<xs:element xmlns:xs="http://www.w3.org/2001/XMLSchema"/>',
                }),
                XeneverInvalidSchemaError,
                /The root element of an XSD is `xs:schema`/v
            );
        });

        test('Check their attributes', async () => {
            await expectSchemaError(
                loadSchema('', { attributes: 'targetNamespace=""' }),
                XeneverInvalidSchemaError,
                /A target namespace must not be empty/v
            );
            await expectSchemaError(
                loadSchema('', { attributes: 'elementFormDefault="yes"' }),
                XeneverInvalidSchemaError,
                /`elementFormDefault` must be `qualified` or `unqualified`/v
            );
            await expectSchemaError(
                loadSchema('', { attributes: 'blockDefault="list"' }),
                XeneverInvalidSchemaError,
                /`blockDefault` must be `#all` or a list of `extension`, `restriction` and `substitution`/v
            );
            await expectSchemaError(
                loadSchema('', { attributes: 'finalDefault="substitution"' }),
                XeneverInvalidSchemaError,
                /`finalDefault` must be/v
            );
            const { elements } = await loadSchema('<xs:element name="a"/>', {
                attributes: 'blockDefault="#all" finalDefault="" version="1" id="s"',
            });
            expect(elements).to.have.length(1);
        });

        test('Read only their unqualified name and id, and xml:lang, and annotations around includes and components', async () => {
            const { elements } = await loadFiles({
                [mainPath]: schema(
                    `<xs:annotation/><xs:include schemaLocation="other.xsd"/><xs:annotation/>
                    <xs:element p:name="c" p:id="1 2" p:lang="not a language" name="a" xmlns:p="urn:p"/>
                    <xs:annotation><xs:appinfo><xs:element id="1a"/></xs:appinfo></xs:annotation>
                    <xs:element name="r"><xs:complexType><xs:sequence id="s"><xs:element ref="a"/></xs:sequence></xs:complexType></xs:element>`,
                    'blockDefault="extension" finalDefault="extension"'
                ),
                '/schemas/other.xsd': schema('<xs:element name="c"/>'),
            });
            expect(elements.map(({ name }) => name)).to.deep.equal(['a', 'r', 'c']);
        });

        test('Take ids only from XSD elements, not from documentation', async () => {
            const { elements } = await loadSchema(
                '<xs:annotation><xs:documentation><xs:element id="s"/></xs:documentation></xs:annotation><xs:element name="a" id="s"/>'
            );
            expect(elements).to.have.length(1);
        });

        test('Check `xml:lang` on XSD elements, not in documentation', async () => {
            const { elements } = await loadSchema(
                `<xs:annotation><xs:documentation xml:lang="en-US"><p xml:lang="not a language"/></xs:documentation></xs:annotation>
                <xs:element name="a" xml:lang=""><xs:annotation><xs:documentation xml:lang=" en "/></xs:annotation></xs:element>`,
                { attributes: 'xml:lang="EN"' }
            );
            expect(elements).to.have.length(1);
            const based = await loadSchema(
                '<xs:element name="a" xml:base="https://example.com/"/>'
            );
            expect(based.elements).to.have.length(1);
            await expectSchemaError(
                loadSchema('', { attributes: 'xml:lang="en_US"' }),
                XeneverInvalidSchemaError,
                /"en_US" is not a valid `xml:lang`/v
            );
        });

        test('Put includes and imports first', async () => {
            await expectSchemaError(
                loadSchema('<xs:element name="a"/><xs:import namespace="urn:x"/>'),
                XeneverInvalidSchemaError,
                /`xs:import` is not allowed here in `xs:schema`/v
            );
        });

        test('Name every global component once', async () => {
            await expectSchemaError(
                loadSchema('<xs:element type="xs:string"/>'),
                XeneverInvalidSchemaError,
                /A global component has a `name`/v
            );
            await expectSchemaError(
                loadSchema('<xs:group name="1a"><xs:sequence/></xs:group>'),
                XeneverInvalidSchemaError,
                /"1a" is not an NCName/v
            );
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema(
                        '<xs:include schemaLocation="a.xsd"/><xs:simpleType name="T"><xs:restriction base="xs:int"/></xs:simpleType>',
                        'targetNamespace="urn:t"'
                    ),
                    '/schemas/a.xsd': schema(
                        '<xs:complexType name="T"/>',
                        'targetNamespace="urn:t"'
                    ),
                }),
                XeneverInvalidSchemaError,
                /^\{urn:t\}T is already defined \(at \/xs:schema\/xs:simpleType in \/schemas\/main\.xsd, line 1\)/v,
                { filePath: '/schemas/a.xsd' }
            );
            const { elements, types } = await loadSchema(
                '<xs:element name="a"/><xs:complexType name="a"/><xs:attribute name="a"/><xs:group name="a"><xs:sequence/></xs:group><xs:attributeGroup name="a"/>'
            );
            expect([elements.length, types.length]).to.deep.equal([1, 1]);
        });
    });

    suite('Schemas of the XML Schema namespace', () => {
        const xsdTns = `targetNamespace="${xsdNamespace}" elementFormDefault="qualified"`;

        test('Read a definition of xs:anyType as it is as xs:anyType, as the schema for schemas has', async () => {
            const { elements, types } = await loadSchema(
                `<xs:complexType name="anyType" mixed="true" final="">
                    <xs:sequence><xs:any minOccurs="0" maxOccurs="unbounded" processContents="lax"/></xs:sequence>
                    <xs:anyAttribute processContents="lax"/>
                </xs:complexType>
                <xs:element name="e" type="xs:anyType"/>
                <xs:element name="untyped"/>
                <xs:element name="n" type="xs:int"/>`,
                // As the schema for schemas has, though the built-in xs:anyType blocks nothing.
                { attributes: `${xsdTns} blockDefault="#all"` }
            );
            const [e, untyped] = elements;
            expect(types).to.deep.equal([]);
            expect(e!.type).to.equal(untyped!.type);
            expect(e!.type).to.include({ name: 'anyType', namespace: xsdNamespace });
            const document = (text: string): string =>
                `<xs:e xmlns:xs="${xsdNamespace}">t<xs:n>${text}</xs:n></xs:e>`;
            expect(parse(document('1'), e!)).to.have.nested.property('children.length', 2);
            expect(() => parse(document('x'), e!)).to.throw(
                XeneverValidationError,
                /not a valid int/v
            );
        });

        test('Resolve the types they define besides the built-in ones', async () => {
            const { elements, types } = await loadSchema(
                `<xs:simpleType name="code"><xs:restriction base="xs:token"><xs:length value="2"/></xs:restriction></xs:simpleType>
                <xs:element name="e" type="xs:code"/>`,
                { attributes: xsdTns }
            );
            expect(types.map(({ name, namespace }) => [namespace, name])).to.deep.equal([
                [xsdNamespace, 'code'],
            ]);
            expect(parse(`<xs:e xmlns:xs="${xsdNamespace}"> ab </xs:e>`, elements[0]!)).to.equal(
                'ab'
            );
            await expectSchemaError(
                loadSchema('<xs:element name="e" type="xs:other"/>', { attributes: xsdTns }),
                XeneverInvalidSchemaError,
                /^`xs:other` is not a built-in type/v
            );
        });

        test('Load when imported from a local file or the catalog, like any other', async () => {
            const anyType = `<xs:complexType name="anyType" mixed="true">
                <xs:sequence><xs:any minOccurs="0" maxOccurs="unbounded" processContents="lax"/></xs:sequence>
                <xs:anyAttribute processContents="lax"/>
            </xs:complexType>`;
            const files = (location: string): Record<string, string> => ({
                [mainPath]: schema(
                    `<xs:import namespace="${xsdNamespace}" schemaLocation="${location}"/>
                    <xs:element name="e" type="xs:mine"/>
                    <xs:element name="any" type="xs:anyType"/>`
                ),
                '/schemas/b.xsd': schema(
                    `${anyType}<xs:simpleType name="mine"><xs:restriction base="xs:int"/></xs:simpleType>`,
                    xsdTns
                ),
            });
            const { elements, types } = await loadFiles(files('b.xsd'));
            expect(types.map(({ name, namespace }) => [namespace, name])).to.deep.equal([
                [xsdNamespace, 'mine'],
            ]);
            expect(parse('<e>01</e>', elements[0]!)).to.equal(1);
            expect(elements[1]!.type).to.include({ name: 'anyType', namespace: xsdNamespace });
            const remote = 'https://www.w3.org/2001/XMLSchema.xsd';
            const { elements: mapped } = await loadFiles(files(remote), {
                catalog: { [remote]: '/schemas/b.xsd' },
            });
            expect(parse('<e>2</e>', mapped[0]!)).to.equal(2);
        });

        test('Throw that redefining a built-in type, as the schema for schemas does, is unsupported', async () => {
            await expectSchemaError(
                loadFiles({
                    [mainPath]: schema(
                        `<xs:import namespace="${xsdNamespace}" schemaLocation="b.xsd"/><xs:element name="e"/>`
                    ),
                    '/schemas/b.xsd': schema(
                        '<xs:simpleType name="string"><xs:restriction base="xs:anySimpleType"/></xs:simpleType>',
                        xsdTns
                    ),
                }),
                XeneverUnsupportedError,
                /^Type `string` in the XML Schema namespace is a built-in type, and redefining built-in types isn't supported/v,
                { filePath: '/schemas/b.xsd' }
            );
        });
    });

    suite('`ordered`', () => {
        test('Names a complex type or global element with an anonymous complex type', async () => {
            const body = `<xs:simpleType name="S"><xs:restriction base="xs:string"/></xs:simpleType>
                <xs:element name="named" type="S"/>
                <xs:complexType name="Empty"/>`;
            const thrown: unknown = await expect(
                loadSchema(body, { ordered: ['missing'] })
            ).to.be.rejectedWith(
                XeneverOptionError,
                '`ordered` names "missing", which is neither a type nor a global element. Names use Clark notation, {namespace}local, or local alone for no namespace'
            );
            expect(thrown).to.be.an.instanceOf(XeneverError);
            expect(thrown).to.have.property('name', 'XeneverOptionError');
            await expect(loadSchema(body, { ordered: ['S'] })).to.be.rejectedWith(
                XeneverOptionError,
                '`ordered` names "S", a simple type; name a complex type instead'
            );
            await expect(loadSchema(body, { ordered: ['named'] })).to.be.rejectedWith(
                XeneverOptionError,
                '`ordered` names the element "named", whose type is not an anonymous complex type; name its type instead'
            );
            await expect(loadSchema(body, { ordered: ['Empty'] })).to.be.rejectedWith(
                XeneverOptionError,
                '`ordered` names "Empty", whose type has no child elements to order'
            );
        });

        test('Suggests the names with the local name of one that matches nothing', async () => {
            const body = `<xs:complexType name="Body"><xs:sequence><xs:element name="p" type="xs:int"/></xs:sequence></xs:complexType>
                <xs:element name="Body" type="t:Body"/>`;
            const attributes = 'targetNamespace="urn:t" xmlns:t="urn:t"';
            await expect(loadSchema(body, { attributes, ordered: ['Body'] })).to.be.rejectedWith(
                XeneverOptionError,
                '`ordered` names "Body", which is neither a type nor a global element. Names use Clark notation, {namespace}local, or local alone for no namespace: did you mean "{urn:t}Body"?'
            );
            await expect(
                loadSchema(body, { attributes, ordered: ['{urn:other}Body'] })
            ).to.be.rejectedWith(XeneverOptionError, /did you mean "\{urn:t\}Body"\?$/v);
            await expect(loadSchema(body, { attributes, ordered: ['Head'] })).to.be.rejectedWith(
                XeneverOptionError,
                /or local alone for no namespace$/v
            );
        });

        test('Suggests every name in another namespace with the local name, and no other', async () => {
            await expect(
                loadFiles(
                    {
                        [mainPath]: schema(
                            `<xs:import namespace="urn:o" schemaLocation="other.xsd"/>
                            <xs:complexType name="Body"><xs:sequence><xs:element name="p" type="xs:int"/></xs:sequence></xs:complexType>
                            <xs:complexType name="Head"/>`,
                            'targetNamespace="urn:t"'
                        ),
                        '/schemas/other.xsd': schema(
                            '<xs:element name="Body"/>',
                            'targetNamespace="urn:o"'
                        ),
                    },
                    { ordered: ['Body'] }
                )
            ).to.be.rejectedWith(
                XeneverOptionError,
                /for no namespace: did you mean "\{urn:t\}Body" or "\{urn:o\}Body"\?$/v
            );
        });

        test('Names a global element whose anonymous complex type follows an annotation', async () => {
            const { elements } = await loadSchema(
                '<xs:element name="e"><xs:annotation/><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/></xs:sequence></xs:complexType></xs:element>',
                { ordered: ['e'] }
            );
            expect(elements[0]!.type).to.include({ ordered: true });
        });
    });

    suite('Entry points', () => {
        test('The main entry never imports the loader', async () => {
            const root = Path.resolve('dist');
            const seen = new Set<string>();
            const visit = async (file: string): Promise<void> => {
                if (seen.has(file)) {
                    return;
                }
                seen.add(file);
                const text = await readFile(file, 'utf8');
                for (const match of text.matchAll(/from '(?<specifier>[^']+)'/gv)) {
                    const { specifier } = match.groups as { readonly specifier: string };
                    if (specifier.startsWith('.')) {
                        await visit(Path.resolve(Path.dirname(file), specifier));
                    } else if (specifier.startsWith('#internal/')) {
                        await visit(Path.join(root, specifier.slice('#internal/'.length)));
                    }
                }
            };
            await visit(Path.join(root, 'index.js'));
            const reached = [...seen].map(file => Path.relative(root, file));
            expect(reached).to.include('lib/parse.js');
            expect(reached.filter(file => file.startsWith('lib/xsd/'))).to.deep.equal([]);
        });
    });
});
