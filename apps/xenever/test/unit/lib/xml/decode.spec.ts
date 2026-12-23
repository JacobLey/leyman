import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { decodeXml, parse, x, XeneverXmlError } from 'xenever';

/**
 * UTF-8 as documents write it.
 */
// eslint-disable-next-line unicorn/text-encoding-identifier-case -- The name IANA registers, and XML documents use
const utf8Label = 'UTF-8';

const name = x.element('name', x.string());

/**
 * A document that declares its encoding.
 *
 * @param encoding - as the declaration names it
 * @returns `name` with an accented letter in it
 */
const declared = (encoding: string): string =>
    `<?xml version="1.0" encoding="${encoding}"?><name>Marié</name>`;

/**
 * Encodes text as UTF-16 with its byte order mark.
 *
 * @param text - what to encode
 * @param isBigEndian - whether the high byte comes first
 * @returns its bytes
 */
const utf16 = (text: string, isBigEndian: boolean): Uint8Array => {
    const bytes = Buffer.from(`\u{FEFF}${text}`, 'utf16le');
    return isBigEndian ? bytes.swap16() : bytes;
};

suite('decodeXml', () => {
    for (const [description, bytes] of [
        ['UTF-8 without a declaration', Buffer.from('<name>Marié</name>')],
        ['UTF-8 with a byte order mark', Buffer.from('\u{FEFF}<name>Marié</name>')],
        ['Declared UTF-8', Buffer.from(declared(utf8Label))],
        [
            'Declared UTF-8 with a byte order mark',
            Buffer.from(`\u{FEFF}${declared(utf8Label.toLowerCase())}`),
        ],
        ['Declared ISO-8859-1', Buffer.from(declared('ISO-8859-1'), 'latin1')],
        [
            'An encoding declared in single quotes, with spaces',
            Buffer.from(
                "<?xml version='1.0'\n\tencoding = 'iso-8859-1' ?><name>Marié</name>",
                'latin1'
            ),
        ],
        ['Little-endian UTF-16', utf16('<name>Marié</name>', false)],
        ['Big-endian UTF-16', utf16('<name>Marié</name>', true)],
        ['Declared little-endian UTF-16', utf16(declared('UTF-16'), false)],
        ['Declared big-endian UTF-16', utf16(declared('UTF-16'), true)],
    ] as const) {
        test(description, () => {
            expect(parse(decodeXml(bytes), name)).to.equal('Marié');
        });
    }

    test('An encoding in an attribute is not a declaration', () => {
        const document = x.element(
            'r',
            x.complex({ attributes: [x.attribute('encoding', x.string())] })
        );
        expect(parse(decodeXml(Buffer.from('<r encoding="latin1é"/>')), document)).to.deep.equal({
            attributes: { encoding: 'latin1é' },
        });
    });

    test('Keeps the byte order mark', () => {
        expect(decodeXml(Buffer.from('\u{FEFF}<a/>'))).to.equal('\u{FEFF}<a/>');
    });

    for (const [description, bytes, reason] of [
        [
            'Bytes that are not of the encoding',
            Buffer.from('<name>Marié</name>', 'latin1'),
            /^The document is not valid utf-8 /v,
        ],
        [
            'An encoding nothing knows',
            Buffer.from(declared('EBCDIC')),
            /^The encoding "EBCDIC" is not supported /v,
        ],
        [
            'UTF-16 without a byte order mark',
            Buffer.from(declared('UTF-16')),
            /^The declared encoding is "UTF-16", which needs a byte order mark /v,
        ],
        [
            'A byte order mark of UTF-8 with UTF-16 declared',
            Buffer.from(`\u{FEFF}${declared('UTF-16')}`),
            /^The byte order mark is of utf-8, and the declared encoding is "UTF-16" /v,
        ],
        [
            'A byte order mark of UTF-16 with UTF-8 declared',
            utf16(declared(utf8Label), false),
            /^The byte order mark is of utf-16le, and the declared encoding is "UTF-8" /v,
        ],
    ] as const) {
        test(`${description} is an error`, () => {
            expect(() => decodeXml(bytes))
                .to.throw(XeneverXmlError, reason)
                .that.includes({ line: 1, column: 1, offset: 0, path: '/' });
        });
    }
});
