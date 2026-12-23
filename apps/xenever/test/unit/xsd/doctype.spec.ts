import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, XeneverInvalidSchemaError, XeneverUnsupportedError } from 'xenever';
import { expectSchemaError, loadFiles, mainPath, schema } from './helpers.js';

const body = schema('<xs:element name="a" type="xs:int"/>');

suite('loadXsd DOCTYPE', () => {
    test('Loads a schema with a DOCTYPE like that of XML Signature', async () => {
        const { elements } = await loadFiles({
            [mainPath]: `<?xml version="1.0" encoding="utf-8"?>
<!-- <!DOCTYPE none> -->
<!DOCTYPE schema
  PUBLIC "-//W3C//DTD XMLSchema 200102//EN" "https://www.w3.org/2001/XMLSchema.dtd"
 [
   <!ATTLIST schema
     xmlns:ds CDATA #FIXED "http://www.w3.org/2000/09/xmldsig#"
     xmlns CDATA #IMPLIED>
   <!ENTITY dsig 'http://www.w3.org/2000/09/xmldsig#'>
   <!ENTITY % p ''>
   <!ENTITY % s ''>
   <!-- ]> -->
   <?note ]>?>
  ]>
${body}`,
        });
        expect(parse('<a>1</a>', elements[0]!)).to.equal(1);
    });

    for (const [description, doctype] of [
        ['nothing but a name', '<!DOCTYPE xs:schema>'],
        ['a system identifier', `<!DOCTYPE xs:schema SYSTEM "a>[b.dtd">`],
        ['an empty subset', '<!DOCTYPE xs:schema []>'],
        [
            'quotes around its delimiters',
            `<!DOCTYPE xs:schema [<!ENTITY a "]>"><!ENTITY b ']>'>] >`,
        ],
        [
            'attributes without defaults',
            '<!DOCTYPE xs:schema [<!ATTLIST xs:schema id ID #IMPLIED kind (a|b) #REQUIRED>]>',
        ],
        [
            'a default for a namespace declaration',
            '<!DOCTYPE a [<!ATTLIST a xmlns CDATA "urn:a">]>',
        ],
    ] as const) {
        test(`Skips a DOCTYPE with ${description}`, async () => {
            const { elements } = await loadFiles({ [mainPath]: `${doctype}${body}` });
            expect(elements).to.have.lengthOf(1);
        });
    }

    test('Keeps the lines and columns of what follows', async () => {
        await expectSchemaError(
            loadFiles({
                [mainPath]: `<!DOCTYPE a [\r\n<!ENTITY é "😀">\n]><xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:nope/></xs:schema>`,
            }),
            XeneverInvalidSchemaError,
            /xs:nope/v,
            { line: 3, column: 58 }
        );
    });

    test('Never expands an entity it declares', async () => {
        await expectSchemaError(
            loadFiles({
                [mainPath]: `<!DOCTYPE a [<!ENTITY t "xs:int">]>${schema('<xs:element name="a" type="&t;"/>')}`,
            }),
            XeneverInvalidSchemaError,
            /^Not well-formed XML: .*&t;/v
        );
    });

    test('Rejects a default for an attribute', async () => {
        await expectSchemaError(
            loadFiles({
                [mainPath]: `<!DOCTYPE a [\n<!ATTLIST xs:element\n  nillable (true|false) "true">]>${body}`,
            }),
            XeneverUnsupportedError,
            /^The default the DOCTYPE gives the attribute `nillable` is not supported/v,
            { line: 3, column: 3, filePath: mainPath }
        );
    });

    test('Rejects a reference to a parameter entity', async () => {
        await expectSchemaError(
            loadFiles({
                [mainPath]: `<!DOCTYPE a [<!ENTITY % p SYSTEM "file:///etc/passwd"> %p;]>${body}`,
            }),
            XeneverUnsupportedError,
            /^The parameter entity reference `%p;` in the DOCTYPE is not supported/v,
            { line: 1, column: 56 }
        );
    });

    for (const [description, doctype] of [
        ['is not closed', '<!DOCTYPE a '],
        ['has a subset that is not closed', '<!DOCTYPE a [<!ENTITY a "b">'],
        ['has a comment that is not closed', '<!DOCTYPE a [<!-- > ]>'],
        ['has something that is not a declaration', '<!DOCTYPE a [ <a/> ]>'],
    ] as const) {
        test(`Rejects a DOCTYPE that ${description}`, async () => {
            await expectSchemaError(
                loadFiles({ [mainPath]: `\n${doctype}${body}` }),
                XeneverInvalidSchemaError,
                /^Not well-formed XML: The DOCTYPE is not closed/v,
                { line: 2, column: 1 }
            );
        });
    }

    test('Rejects a second DOCTYPE', async () => {
        await expectSchemaError(
            loadFiles({ [mainPath]: `<!DOCTYPE a><!DOCTYPE a>${body}` }),
            XeneverInvalidSchemaError,
            /^A DOCTYPE is not allowed \(at \/ in /v,
            { column: 13 }
        );
    });
});
