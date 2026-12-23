import type { InputText, Uint8ArrayBuffer } from 'iso-crypto';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import * as BufferOutputs from 'iso-crypto/unsafe-buffer-outputs';
import * as LegacyErrors from 'iso-crypto/unsafe-legacy-errors';
import { suite, test } from 'mocha-chain';
import * as BrowserBufferOutputs from '#internal/iso/buffer-outputs/browser.js';
import { ownBytes } from '#internal/iso/lib/bytes-length.js';

const data = 'This is my message';
const secret = 'secret';
// Private keys, whose public keys are always the same
const anne = new Uint8Array([7]);
const bob = new Uint8Array([8]);
const bobPublic = IsoCrypto.generateEccPublicKey(bob);
const ed25519Key = new Uint8Array(32);

/**
 * Every output of a function that returns bytes, by the function's name, and the property if it returns several.
 *
 * @param iso - an entry point of iso-crypto
 * @returns the outputs
 */
const everyOutput = async (iso: typeof IsoCrypto): Promise<Record<string, Uint8ArrayBuffer>> => {
    const encrypted = await iso.encrypt({ data, secret });
    const eccEncrypted = await iso.eccEncrypt({ data, privateKey: anne, publicKey: bobPublic });
    const sealed = await iso.seal({ data, publicKey: bobPublic });
    return {
        compressEccPublicKey: iso.compressEccPublicKey(iso.decompressEccPublicKey(bobPublic)),
        decode: iso.decode(data),
        'decodeObject.key': iso.decodeObject({ key: data }).key,
        decompressEccPublicKey: iso.decompressEccPublicKey(bobPublic),
        decrypt: await iso.decrypt({ ...encrypted, secret }),
        'deriveKey HKDF': await iso.deriveKey({ secret, salt: '' }, { algorithm: 'HKDF' }),
        'deriveKey PBKDF2': await iso.deriveKey({ secret, salt: '' }, { iterations: 1 }),
        eccDecrypt: await iso.eccDecrypt({ ...eccEncrypted, privateKey: bob }),
        'eccEncrypt.encrypted': eccEncrypted.encrypted,
        'eccEncrypt.iv': eccEncrypted.iv,
        'eccEncrypt.publicKey': eccEncrypted.publicKey,
        'encrypt.encrypted': encrypted.encrypted,
        'encrypt.iv': encrypted.iv,
        generateEccPublicKey: iso.generateEccPublicKey(anne),
        generateEd25519PrivateKey: await iso.generateEd25519PrivateKey(),
        generateEd25519PublicKey: await iso.generateEd25519PublicKey(ed25519Key),
        hash: await iso.hash(data),
        'hash SHA1': await iso.hash(data, { algorithm: 'SHA1' }),
        'hash raw': await iso.hash(data, 'raw'),
        hmac: await iso.hmac({ data, secret }),
        open: await iso.open({ sealed, privateKey: bob }),
        randomBytes: await iso.randomBytes(16),
        'randomBytes 0': await iso.randomBytes(0),
        seal: sealed,
        signEd25519: await iso.signEd25519({ data, privateKey: ed25519Key }),
    };
};

/**
 * Whether bytes are a plain `Uint8Array`, with nothing else in their memory.
 *
 * @param bytes - an output
 * @returns false for a subclass such as `Buffer`, or for a view of part of a larger memory
 */
const isPlain = (bytes: Uint8ArrayBuffer): boolean =>
    Object.getPrototypeOf(bytes) === Uint8Array.prototype &&
    bytes.byteLength === bytes.buffer.byteLength;

suite('Outputs', () => {
    const plainEntryPoints = {
        'iso-crypto': IsoCrypto,
        'iso-crypto/unsafe-legacy-errors': LegacyErrors,
    };
    for (const [name, iso] of Object.entries(plainEntryPoints)) {
        test(`Each output of ${name} is a plain Uint8Array on memory of its own`, async () => {
            const outputs = await everyOutput(iso);
            expect(
                Object.entries(outputs)
                    .filter(([, bytes]) => !isPlain(bytes))
                    .map(([output]) => output)
            ).to.deep.equal([]);
        });
    }

    test('unsafe-buffer-outputs gives a Buffer for the outputs that were one in 4.1.0, and no others', async () => {
        const outputs = await everyOutput(BufferOutputs);
        expect(
            Object.entries(outputs)
                .filter(([, bytes]) => Buffer.isBuffer(bytes))
                .map(([output]) => output)
        ).to.deep.equal([
            'eccEncrypt.iv',
            'eccEncrypt.publicKey',
            'encrypt.iv',
            'generateEccPublicKey',
            'generateEd25519PrivateKey',
            'hash',
            'hash SHA1',
            'hmac',
            'randomBytes',
            'randomBytes 0',
            'signEd25519',
        ]);
        expect(
            Object.values(outputs).filter(bytes => !Buffer.isBuffer(bytes) && !isPlain(bytes))
        ).to.deep.equal([]);
    });

    test('unsafe-buffer-outputs has the same bytes', async () => {
        const [plain, buffers] = await Promise.all([
            everyOutput(IsoCrypto),
            everyOutput(BufferOutputs),
        ]);
        for (const name of [
            'generateEccPublicKey',
            'hash',
            'hash SHA1',
            'hash raw',
            'hmac',
            'signEd25519',
        ]) {
            expect([...buffers[name]!], name).to.deep.equal([...plain[name]!]);
        }
        expect(
            [buffers['encrypt.iv'], buffers['eccEncrypt.iv'], buffers.randomBytes].map(
                bytes => bytes!.byteLength
            )
        ).to.deep.equal([12, 12, 16]);
        await expect(
            BufferOutputs.hash(data, { algorithm: 'SHA2', size: 512 })
        ).to.eventually.have.property('byteLength', 64);
    });

    test('A private key of unsafe-buffer-outputs is a Buffer unless it starts with a zero byte, as in 4.1.0', async () => {
        // Half of p521's keys start with one
        const keys = await Promise.all(
            Array.from({ length: 64 }, async () => BufferOutputs.generateEccPrivateKey('p521'))
        );
        expect(new Set(keys.map(key => key[0]))).to.deep.equal(new Set([0, 1]));
        for (const key of keys) {
            expect(key).to.have.property('byteLength', 66);
            expect(Buffer.isBuffer(key)).to.equal(key[0] !== 0);
        }
    });

    test('A private key of iso-crypto is plain, whatever it starts with', async () => {
        const keys = await Promise.all(
            Array.from({ length: 64 }, async () => IsoCrypto.generateEccPrivateKey('p521'))
        );
        expect(new Set(keys.map(key => key[0]))).to.deep.equal(new Set([0, 1]));
        expect(keys.filter(key => !isPlain(key))).to.deep.equal([]);
    });

    test('Every function that returns bytes is among these outputs', async () => {
        const functions = Object.entries(IsoCrypto)
            // The classes and enums start with a capital
            .filter(([name, value]) => typeof value === 'function' && /^[a-z]/v.test(name))
            .map(([name]) => name);
        const covered = Object.keys(await everyOutput(IsoCrypto)).map(
            name => name.split(/[ .]/v, 1)[0]
        );
        expect(
            new Set([
                ...covered,
                'encode',
                'encodeObject',
                'generateEccPrivateKey',
                'verifyEd25519',
                'verifyHmac',
            ])
        ).to.deep.equal(new Set(functions));
    });

    test('In the browser, unsafe-buffer-outputs returns the same bytes as iso-crypto', () => {
        const bytes = new Uint8Array([1, 2, 3]);
        expect(BrowserBufferOutputs.toBufferOutput(bytes)).to.eq(bytes);
    });

    suite('Bytes returned as they were given are a copy', () => {
        const compressed = bobPublic;
        const uncompressed = IsoCrypto.decompressEccPublicKey(bobPublic);
        const calls: Readonly<
            Record<
                string,
                {
                    bytes: Uint8ArrayBuffer;
                    run: (input: InputText) => Promise<Uint8ArrayBuffer> | Uint8ArrayBuffer;
                }
            >
        > = {
            compressEccPublicKey: {
                bytes: compressed,
                run: input => IsoCrypto.compressEccPublicKey(input),
            },
            decode: { bytes: compressed, run: input => IsoCrypto.decode(input) },
            decompressEccPublicKey: {
                bytes: uncompressed,
                run: input => IsoCrypto.decompressEccPublicKey(input),
            },
            'hash raw': { bytes: compressed, run: async input => IsoCrypto.hash(input, 'raw') },
        };

        for (const [name, { bytes, run }] of Object.entries(calls)) {
            test(name, async () => {
                const plain = new Uint8Array(bytes);
                for (const { input, memory } of [
                    { input: plain, memory: plain },
                    { input: { text: plain, encoding: 'raw' }, memory: plain },
                    // A view of the pool, which holds other data
                    ...[Buffer.from(bytes)].map(buffer => ({ input: buffer, memory: buffer })),
                ] as const) {
                    const output = await run(input);
                    expect(isPlain(output)).to.equal(true);
                    expect([...output]).to.deep.equal([...bytes]);

                    // Wiping either leaves the other
                    output.fill(0);
                    expect([...memory]).to.deep.equal([...bytes]);
                    const again = run(input);
                    memory.fill(0);
                    expect([...(await again)]).to.deep.equal([...bytes]);
                    memory.set(bytes);
                }
            });
        }
    });

    test('ownBytes copies a view of part of a memory, and nothing else', () => {
        const whole = Buffer.from(new ArrayBuffer(3));
        whole.set([1, 2, 3]);
        const own = ownBytes(whole);
        expect(isPlain(own)).to.equal(true);
        expect([...own]).to.deep.equal([1, 2, 3]);
        expect(own.buffer).to.eq(whole.buffer);

        const { buffer } = new Uint8Array([0, 1, 2, 3, 4]);
        for (const [offset, length, expected] of [
            [1, 3, [1, 2, 3]],
            [0, 3, [0, 1, 2]],
            [2, 3, [2, 3, 4]],
        ] as const) {
            const copy = ownBytes(Buffer.from(buffer, offset, length));
            expect(isPlain(copy)).to.equal(true);
            expect([...copy]).to.deep.equal(expected);
        }
    });
});
