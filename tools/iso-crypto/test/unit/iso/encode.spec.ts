import { constants } from 'node:buffer';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as Encode from '#encode';

// Fixed seeds keep every run the same
const options = { numRuns: 500, seed: 20_261_223 };

const encoder = new TextEncoder();
/**
 * Bytes that are UTF-8: of any text, half of it after a byte order mark.
 */
const utf8Bytes = fc
    .tuple(fc.constantFrom('', '\u{FEFF}'), fc.string({ unit: 'binary', size: 'medium' }))
    .map(([mark, text]) => encoder.encode(mark + text));
/**
 * Text that may have lone surrogates.
 */
const anyText = fc
    .array(fc.oneof(fc.integer({ min: 0, max: 0xffff }), fc.integer({ min: 0xd800, max: 0xdfff })))
    .map(units => units.map(unit => String.fromCodePoint(unit)).join(''));

suite('Encode', () => {
    suite('Round trips', () => {
        for (const encoding of ['base64', 'base64url', 'hex'] as const) {
            test(`Any bytes come back from ${encoding}`, () => {
                fc.assert(
                    fc.property(fc.uint8Array({ size: 'medium' }), bytes => {
                        const text = Encode.encode(new Uint8Array(bytes), encoding);
                        expect([...Encode.decode({ text, encoding })]).to.deep.equal([...bytes]);
                    }),
                    options
                );
            });
        }

        for (const encoding of ['utf8', 'unsafe-lossy-utf8'] as const) {
            test(`Any UTF-8 bytes come back from ${encoding}`, () => {
                fc.assert(
                    fc.property(utf8Bytes, bytes => {
                        const text = Encode.encode(bytes, encoding);
                        expect([...Encode.decode({ text, encoding })]).to.deep.equal([...bytes]);
                    }),
                    options
                );
            });
        }

        test('utf8 refuses the bytes that would not come back, and no others', () => {
            const encodeOrRefuse = (bytes: Uint8Array<ArrayBuffer>): string | null => {
                try {
                    return Encode.encode(bytes, 'utf8');
                } catch {
                    return null;
                }
            };
            fc.assert(
                fc.property(
                    // Mostly short, or nearly every one would have a byte that isn't UTF-8
                    fc.uint8Array({ maxLength: 4 }).map(bytes => new Uint8Array(bytes)),
                    bytes => {
                        // Node.js's own conversion, which replaces what isn't valid
                        const lossy = Buffer.from(bytes).toString('utf8');
                        const isUnchanged = Buffer.from(lossy, 'utf8').equals(bytes);
                        expect(encodeOrRefuse(bytes)).to.equal(isUnchanged ? lossy : null);
                    }
                ),
                options
            );
        });
    });

    test('Text reads as Buffer reads it, and utf8 refuses only text with a lone surrogate', () => {
        fc.assert(
            fc.property(anyText, text => {
                const bytes = [...Buffer.from(text, 'utf8')];
                expect([...Encode.decode({ text, encoding: 'unsafe-lossy-utf8' })]).to.deep.equal(
                    bytes
                );
                if (/\p{Surrogate}/v.test(text)) {
                    expect(() => Encode.decode(text)).to.throw(IsoCrypto.IsoCryptoInputError);
                } else {
                    expect([...Encode.decode(text)]).to.deep.equal(bytes);
                }
            }),
            options
        );
    });

    test('types', () => {
        expectTypeOf(IsoCrypto).toExtend<Pick<typeof Encode, 'decode' | 'encode'>>();
    });

    suite('decode', () => {
        test('base64', () => {
            for (const encoding of ['base64', 'base64url'] as const) {
                for (const { input, output } of [
                    {
                        input: 'q8Ej',
                        output: [171, 193, 35],
                    },
                    {
                        input: 'q8E=',
                        output: [171, 193],
                    },
                    {
                        input: 'q8E',
                        output: [171, 193],
                    },
                    {
                        input: 'AAASAAA=',
                        output: [0, 0, 18, 0, 0],
                    },
                    {
                        input: 'AAASAAA',
                        output: [0, 0, 18, 0, 0],
                    },
                    {
                        input: '_-Q',
                        output: [255, 228],
                    },
                    {
                        input: '/+Q=',
                        output: [255, 228],
                    },
                    {
                        input: '-_-_--__',
                        output: [251, 255, 191, 251, 239, 255],
                    },
                    {
                        input: '+/+/++//',
                        output: [251, 255, 191, 251, 239, 255],
                    },
                    {
                        input: '-_-_-_Q=======',
                        output: [251, 255, 191, 251, 244],
                    },
                    {
                        input: '+/+/+/Q=======',
                        output: [251, 255, 191, 251, 244],
                    },
                    {
                        input: '',
                        output: [],
                    },
                ]) {
                    const buf = Encode.decode({
                        text: input,
                        encoding,
                    });
                    expect(buf).to.be.an.instanceOf(Uint8Array);
                    expect([...buf]).to.deep.equal(output);
                }
            }
        });

        test('hex', () => {
            for (const { input, output } of [
                {
                    input: 'abc123',
                    output: [171, 193, 35],
                },
                {
                    input: '123',
                    output: [1, 35],
                },
                {
                    input: '0123',
                    output: [1, 35],
                },
                {
                    input: 'ABC123',
                    output: [171, 193, 35],
                },
                {
                    input: '0000120000',
                    output: [0, 0, 18, 0, 0],
                },
                {
                    input: '',
                    output: [],
                },
            ]) {
                expect([
                    ...Encode.decode({
                        text: input,
                        encoding: 'hex',
                    }),
                ]).to.deep.equal(output);
            }

            for (const input of ['abcg', '0x12', 'ab cd', 'zz']) {
                expect(() => Encode.decode({ text: input, encoding: 'hex' })).to.throw(
                    IsoCrypto.IsoCryptoInputError,
                    'Hex text contains characters other than 0-9 and a-f'
                );
            }
        });

        test('base64 with whitespace anywhere', () => {
            const text = Encode.encode(Uint8Array.from([171, 193, 35, 1]), 'base64');
            for (const encoding of ['base64', 'base64url'] as const) {
                // Each at every position, padding included, as MIME, PEM and a form's textarea add it
                for (const space of [' ', '\n', '\r\n', '\t', '\f', '  \n ']) {
                    for (let i = 0; i <= text.length; i++) {
                        const spaced = text.slice(0, i) + space + text.slice(i);
                        expect(
                            [...Encode.decode({ text: spaced, encoding })],
                            JSON.stringify(spaced)
                        ).to.deep.equal([171, 193, 35, 1]);
                        const unpadded = spaced.replaceAll('=', '');
                        expect(
                            [...Encode.decode({ text: unpadded, encoding })],
                            JSON.stringify(unpadded)
                        ).to.deep.equal([171, 193, 35, 1]);
                    }
                }
            }
            for (const other of ['\v', '\u{A0}', '\u{2003}', '\0']) {
                expect(() => Encode.decode({ text: `q8${other}Ej`, encoding: 'base64' })).to.throw(
                    IsoCrypto.IsoCryptoInputError,
                    'Text is not valid base64 or base64url'
                );
            }
        });

        test('hex large input', () => {
            // More characters than V8 matches with a regular expression that backtracks
            const bytes = Encode.decode({ text: '0aF9'.repeat(2_000_000), encoding: 'hex' });
            expect(bytes.byteLength).to.equal(4_000_000);
            expect([...bytes.subarray(-4)]).to.deep.equal([0x0a, 0xf9, 0x0a, 0xf9]);
        });

        test('utf8', () => {
            for (const { input, output } of [
                {
                    input: 'abc123',
                    output: [97, 98, 99, 49, 50, 51],
                },
                {
                    input: '',
                    output: [],
                },
                {
                    input: '\0\u{1}2\u{3456}',
                    output: [0, 1, 50, 227, 145, 150],
                },
            ]) {
                const withDefault = Encode.decode(input);
                expect([...withDefault]).to.deep.equal(output);
                expect(withDefault).to.deep.equal(
                    Encode.decode({
                        text: input,
                        encoding: 'utf8',
                    })
                );
            }
        });

        test('raw', () => {
            for (const arr of [[1, 2, 3, 4], [97, 98, 99, 49, 50, 51], [0, 0, 0], []]) {
                const buf = Uint8Array.from(arr);
                // A new view of the same memory
                for (const decoded of [
                    Encode.decode(buf),
                    Encode.decode({ text: buf, encoding: 'raw' }),
                ]) {
                    expect(decoded).not.to.eq(buf);
                    expect(decoded).to.deep.equal(buf);
                    expect(decoded.buffer).to.eq(buf.buffer);
                }
            }
        });
    });

    suite('encode', () => {
        test('base64', () => {
            for (const { input, output } of [
                {
                    input: [171, 193, 35],
                    output: 'q8Ej',
                },
                {
                    input: [171, 193],
                    output: 'q8E=',
                },
                {
                    input: [0, 0, 18, 0, 0],
                    output: 'AAASAAA=',
                },
                {
                    input: [251, 244],
                    output: '+/Q=',
                },
                {
                    input: [255, 228],
                    output: '/+Q=',
                },
                {
                    input: [251, 255, 191, 251, 239, 255],
                    output: '+/+/++//',
                },
                {
                    input: [251, 255, 191, 251, 244],
                    output: '+/+/+/Q=',
                },
                {
                    input: [],
                    output: '',
                },
            ]) {
                expect(Encode.encode(Uint8Array.from(input), 'base64')).to.equal(output);
            }
        });

        test('base64 large input', () => {
            const input = new Uint8Array(1_000_000);
            for (let i = 0; i < input.length; i++) {
                input[i] = i;
            }
            for (const encoding of ['base64', 'base64url'] as const) {
                const encoded = Encode.encode(input, encoding);
                expect(Encode.decode({ text: encoded, encoding })).to.deep.equal(input);
            }
        });

        test('base64url', () => {
            for (const { input, output } of [
                {
                    input: [171, 193, 35],
                    output: 'q8Ej',
                },
                {
                    input: [171, 193],
                    output: 'q8E',
                },
                {
                    input: [0, 0, 18, 0, 0],
                    output: 'AAASAAA',
                },
                {
                    input: [251, 244],
                    output: '-_Q',
                },
                {
                    input: [255, 228],
                    output: '_-Q',
                },
                {
                    input: [251, 255, 191, 251, 239, 255],
                    output: '-_-_--__',
                },
                {
                    input: [251, 255, 191, 251, 244],
                    output: '-_-_-_Q',
                },
                {
                    input: [],
                    output: '',
                },
            ]) {
                expect(Encode.encode(Uint8Array.from(input), 'base64url')).to.equal(output);
            }
        });

        test('utf8 keeps a byte order mark, as Buffer does', () => {
            const text = '\u{FEFF}abc\u{FEFF}';
            expect(Encode.encode(Encode.decode(text))).to.equal(text);
        });

        test('utf8 encodes valid bytes after refusing others', () => {
            // The first two bytes of a character of three, which a decoder could keep for the next call
            expect(() => Encode.encode(new Uint8Array([0xe2, 0x82]))).to.throw(
                IsoCrypto.IsoCryptoInputError
            );
            expect(Encode.encode(new Uint8Array([97]))).to.equal('a');
        });

        test("utf8 gives Node.js's error for text longer than its strings", () => {
            // Every byte is valid, so the text's length is all that is wrong
            const bytes = new Uint8Array(constants.MAX_STRING_LENGTH + 1);
            expect(() => Encode.encode(bytes)).to.throw(
                Error,
                'Cannot create a string longer than'
            );
        });

        test('hex', () => {
            for (const { input, output } of [
                {
                    input: [171, 193, 35],
                    output: 'abc123',
                },
                {
                    input: [1, 35],
                    output: '0123',
                },
                {
                    input: [0, 0, 18, 0, 0],
                    output: '0000120000',
                },
                {
                    input: [],
                    output: '',
                },
            ]) {
                expect(Encode.encode(Uint8Array.from(input), 'hex')).to.equal(output);
            }
        });

        test('utf8', () => {
            for (const { input, output } of [
                {
                    input: [97, 98, 99, 49, 50, 51],
                    output: 'abc123',
                },
                {
                    input: [],
                    output: '',
                },
                {
                    input: [0, 1, 50, 227, 145, 150],
                    output: '\0\u{1}2\u{3456}',
                },
            ]) {
                const bufInput = Uint8Array.from(input);
                const withDefault = Encode.encode(bufInput);
                expect(withDefault).to.equal(output);
                expect(withDefault).to.equal(Encode.encode(bufInput, 'utf8'));
            }
        });
    });
});
