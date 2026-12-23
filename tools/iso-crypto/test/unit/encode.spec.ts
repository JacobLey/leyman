import type {
    Encoding,
    InputEncoding,
    InputText,
    OutputEncoding,
    Uint8ArrayBuffer,
} from 'iso-crypto';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { decode, decodeObject, encode, encodeObject, IsoCryptoInputError } from 'iso-crypto';
import { suite, test } from 'mocha-chain';

suite('Exported types', () => {
    test('decode takes InputText and returns Uint8ArrayBuffer', () => {
        expectTypeOf(decode).parameter(0).toEqualTypeOf<InputText>();
        expectTypeOf(decode).returns.toEqualTypeOf<Uint8ArrayBuffer>();
    });

    test('Encoding is the four safe encodings, with the unsafe ones only where they are accepted', () => {
        expectTypeOf<Encoding>().toEqualTypeOf<'base64' | 'base64url' | 'hex' | 'utf8'>();
        expectTypeOf<OutputEncoding>().toEqualTypeOf<'unsafe-lossy-utf8' | Encoding>();
        expectTypeOf(encode).parameter(1).toEqualTypeOf<OutputEncoding | undefined>();
        expectTypeOf(encodeObject).parameter(1).toEqualTypeOf<OutputEncoding | undefined>();
        // Loose base64 is only read
        expectTypeOf<InputEncoding>().toEqualTypeOf<
            'unsafe-loose-base64' | 'unsafe-loose-hex' | OutputEncoding
        >();
        expectTypeOf(decodeObject).parameter(1).toEqualTypeOf<InputEncoding | undefined>();
        expectTypeOf<
            Extract<InputText, { text: string }>['encoding']
        >().toEqualTypeOf<InputEncoding>();
    });

    test('Bytes from decode pass back in, whole or sliced', () => {
        const bytes = decode('abc');
        expectTypeOf(bytes.subarray(1)).toExtend<InputText>();
        expect(encode(bytes.subarray(1))).to.equal('bc');
    });
});

// Interfaces have no implicit index signature, unlike type aliases
interface StoredText {
    foo: string;
    bar?: string;
}
interface StoredBytes {
    foo: Uint8ArrayBuffer;
    bar?: Uint8ArrayBuffer;
}

suite('EncodeObject', () => {
    suite('decodeObject', () => {
        test('success', () => {
            const myData = {
                foo: 'abcdef',
                bar: '012345',
            };
            const decoded = decodeObject(myData, 'hex');
            expect(decoded).to.deep.equal({
                foo: decode({ text: 'abcdef', encoding: 'hex' }),
                bar: decode({ text: '012345', encoding: 'hex' }),
            });
            expectTypeOf(decoded).toEqualTypeOf<{
                foo: Uint8ArrayBuffer;
                bar: Uint8ArrayBuffer;
            }>();
        });

        test('Accepts an interface', () => {
            const myData: StoredText = { foo: 'abcdef' };
            const decoded = decodeObject(myData, 'hex');
            expect(decoded).to.deep.equal({ foo: decode({ text: 'abcdef', encoding: 'hex' }) });
            expectTypeOf(decoded).toEqualTypeOf<{
                foo: Uint8ArrayBuffer;
                bar?: Uint8ArrayBuffer;
            }>();
        });

        test('Rejects properties that are not strings', () => {
            expectTypeOf(decodeObject).toBeCallableWith({ foo: 'abc' });
            // @ts-expect-error -- every property must be text
            expectTypeOf(decodeObject).toBeCallableWith({ foo: 1 });
        });

        test('Default utf8', () => {
            const myData: Record<string, string> = {
                foo: '<foo>',
                bar: '<bar>',
            };
            const decoded = decodeObject(myData);
            expect(decoded).to.deep.equal({
                foo: decode('<foo>'),
                bar: decode('<bar>'),
            });
            expectTypeOf(decoded).toEqualTypeOf<Record<string, Uint8ArrayBuffer>>();
        });
    });

    test('unsafe-lossy-utf8 writes U+FFFD for what has no UTF-8, both ways', () => {
        expect(encodeObject({ key: new Uint8Array([97, 255]) }, 'unsafe-lossy-utf8')).to.deep.equal(
            { key: 'a\u{FFFD}' }
        );
        expect(decodeObject({ key: 'a\u{D800}' }, 'unsafe-lossy-utf8')).to.deep.equal({
            key: decode('a\u{FFFD}'),
        });
    });

    test('unsafe-loose-base64 reads what base64 refuses', () => {
        const loose = { padded: 'q8E==', leftover: 'q8F' };
        expect(decodeObject(loose, 'unsafe-loose-base64')).to.deep.equal({
            padded: new Uint8Array([171, 193]),
            leftover: new Uint8Array([171, 193]),
        });
        expect(() => decodeObject(loose, 'base64')).to.throw(IsoCryptoInputError);
    });

    test('unsafe-loose-hex reads what hex refuses', () => {
        const loose = { even: '0abc', odd: 'abc' };
        expect(decodeObject(loose, 'unsafe-loose-hex')).to.deep.equal({
            even: new Uint8Array([10, 188]),
            odd: new Uint8Array([10, 188]),
        });
        expect(() => decodeObject(loose, 'hex')).to.throw(IsoCryptoInputError);
        expect(() => encodeObject({}, 'unsafe-loose-hex' as never)).to.throw(IsoCryptoInputError);
    });

    test('A __proto__ key is a property like any other', () => {
        const text = JSON.parse('{"__proto__":"abcdef"}') as Record<string, string>;
        const decoded = decodeObject(text, 'hex');
        expect(Object.getPrototypeOf(decoded)).to.equal(Object.prototype);
        expect(Object.entries(decoded)).to.deep.equal([
            ['__proto__', decode({ text: 'abcdef', encoding: 'hex' })],
        ]);
        const encoded = encodeObject(decoded, 'hex');
        expect(Object.entries(encoded)).to.deep.equal([['__proto__', 'abcdef']]);
    });

    suite('encodeObject', () => {
        test('success', () => {
            const myData = {
                foo: decode({ text: 'abcdef', encoding: 'hex' }),
                bar: decode({ text: '012345', encoding: 'hex' }),
            };
            const encoded = encodeObject(myData, 'hex');
            expect(encoded).to.deep.equal({
                foo: 'abcdef',
                bar: '012345',
            });
            expectTypeOf(encoded).toEqualTypeOf<{
                foo: string;
                bar: string;
            }>();
        });

        test('Accepts an interface', () => {
            const myData: StoredBytes = { foo: decode({ text: 'abcdef', encoding: 'hex' }) };
            const encoded = encodeObject(myData, 'hex');
            expect(encoded).to.deep.equal({ foo: 'abcdef' });
            expectTypeOf(encoded).toEqualTypeOf<{
                foo: string;
                bar?: string;
            }>();
        });

        test('Default utf8', () => {
            const myData: Record<string, Uint8ArrayBuffer> = {
                foo: decode('<foo>'),
                bar: decode('<bar>'),
            };
            const encoded = encodeObject(myData);
            expect(encoded).to.deep.equal({
                foo: '<foo>',
                bar: '<bar>',
            });
            expectTypeOf(encoded).toEqualTypeOf<Record<string, string>>();
        });
    });
});
