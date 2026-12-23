import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as Encode from '#encode';

suite('Encode', () => {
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
