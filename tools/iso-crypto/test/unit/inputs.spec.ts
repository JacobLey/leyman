import type { InputText, Uint8ArrayBuffer } from 'iso-crypto';
import type * as Derive from '#derive';
import type * as Ecc from '#ecc';
import type * as Ed25519 from '#ed25519';
import type * as Encrypt from '#encrypt';
import type * as Hash from '#hash';
import type * as Hmac from '#hmac';
import type * as Seal from '#seal';
import { expect } from '@leyman/expect';
import { decode, decompressEccPublicKey, encode } from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as BrowserDerive from '#internal/iso/derive/browser.js';
import * as NodeDerive from '#internal/iso/derive/node.js';
import * as BrowserEcc from '#internal/iso/ecc/browser.js';
import * as NodeEcc from '#internal/iso/ecc/node.js';
import * as BrowserEd25519 from '#internal/iso/ed25519/browser.js';
import * as NodeEd25519 from '#internal/iso/ed25519/node.js';
import * as BrowserEncrypt from '#internal/iso/encrypt/browser.js';
import * as NodeEncrypt from '#internal/iso/encrypt/node.js';
import * as BrowserHash from '#internal/iso/hash/browser.js';
import * as NodeHash from '#internal/iso/hash/node.js';
import * as BrowserHmac from '#internal/iso/hmac/browser.js';
import * as NodeHmac from '#internal/iso/hmac/node.js';
import * as BrowserSeal from '#internal/iso/seal/browser.js';
import * as NodeSeal from '#internal/iso/seal/node.js';

type Build = typeof Derive &
    typeof Ecc &
    typeof Ed25519 &
    typeof Encrypt &
    typeof Hash &
    typeof Hmac &
    typeof Seal;

const builds: Readonly<Record<string, Build>> = {
    Browser: {
        ...BrowserDerive,
        ...BrowserEcc,
        ...BrowserEd25519,
        ...BrowserEncrypt,
        ...BrowserHash,
        ...BrowserHmac,
        ...BrowserSeal,
    },
    Node: {
        ...NodeDerive,
        ...NodeEcc,
        ...NodeEd25519,
        ...NodeEncrypt,
        ...NodeHash,
        ...NodeHmac,
        ...NodeSeal,
    },
};

type Inputs<Name extends string> = Readonly<Record<Name, Uint8ArrayBuffer>>;

/**
 * A function to call, with every input it takes as bytes.
 */
interface Call {
    readonly name: string;
    readonly inputs: Inputs<string>;
    /**
     * Calls the function, and returns its result in a form that is the same every time for the same inputs.
     */
    readonly run: (build: Build, inputs: Inputs<string>) => Promise<unknown>;
}

const call = <Name extends string>(
    name: string,
    inputs: Inputs<Name>,
    run: (build: Build, inputs: Inputs<Name>) => Promise<unknown>
): Call => ({ name, inputs, run });

const toHex = async (bytes: Promise<Uint8ArrayBuffer>): Promise<string> =>
    encode(await bytes, 'hex');

const filled = (length: number, value: number): Uint8ArrayBuffer => {
    const bytes = new Uint8Array(length);
    return bytes.fill(value);
};

const data = decode('This is my message');
const additionalData = decode('user:1');
const key = filled(32, 7);
const salt = filled(16, 8);
const raw = { hash: 'raw' } as const;

const anne = filled(32, 1);
const bob = filled(32, 2);
const annePublic = NodeEcc.generateEccPublicKey(anne);
const bobPublic = NodeEcc.generateEccPublicKey(bob);

const signature = await NodeHmac.hmac({ data, secret: key });
const encrypted = await NodeEncrypt.encrypt({ data, secret: key }, { additionalData, ...raw });
const eccEncrypted = await NodeEcc.eccEncrypt(
    { data, privateKey: anne, publicKey: bobPublic },
    { additionalData }
);
const ed25519PublicKey = await NodeEd25519.generateEd25519PublicKey(key);
const ed25519Signature = await NodeEd25519.signEd25519({ data, privateKey: key });
const sealed = await NodeSeal.seal({ data, publicKey: bobPublic }, { info: additionalData });

const calls: readonly Call[] = [
    call('hash', { data }, async (build, input) => toHex(build.hash(input.data))),
    call('hmac', { data, secret: key }, async (build, input) => toHex(build.hmac(input))),
    call('verifyHmac', { data, signature, secret: key }, async (build, input) =>
        build.verifyHmac(input)
    ),
    call('deriveKey with PBKDF2', { salt, secret: key }, async (build, input) =>
        toHex(build.deriveKey(input, { iterations: 1 }))
    ),
    call('deriveKey with HKDF', { salt, info: data, secret: key }, async (build, input) =>
        toHex(build.deriveKey(input, { algorithm: 'HKDF', info: input.info }))
    ),
    call('encrypt', { additionalData, data, secret: key }, async (build, input) => {
        const result = await build.encrypt(input, {
            ...raw,
            additionalData: input.additionalData,
        });
        return toHex(NodeEncrypt.decrypt({ ...result, secret: key }, { additionalData, ...raw }));
    }),
    call('decrypt', { additionalData, ...encrypted, secret: key }, async (build, input) =>
        toHex(build.decrypt(input, { ...raw, additionalData: input.additionalData }))
    ),
    call(
        'eccEncrypt',
        { additionalData, data, privateKey: anne, publicKey: bobPublic },
        async (build, input) => {
            const result = await build.eccEncrypt(input, {
                additionalData: input.additionalData,
            });
            return toHex(NodeEcc.eccDecrypt({ ...result, privateKey: bob }, { additionalData }));
        }
    ),
    call(
        'eccDecrypt',
        {
            additionalData,
            encrypted: eccEncrypted.encrypted,
            iv: eccEncrypted.iv,
            privateKey: bob,
            publicKey: annePublic,
        },
        async (build, input) =>
            toHex(build.eccDecrypt(input, { additionalData: input.additionalData }))
    ),
    // An uncompressed key isn't converted, which would copy it
    ...[bobPublic, decompressEccPublicKey(bobPublic)].map(publicKey =>
        call(
            `seal with a ${publicKey.byteLength} byte public key`,
            { data, publicKey, info: additionalData },
            async (build, input) =>
                toHex(
                    NodeSeal.open(
                        {
                            sealed: await build.seal(input, { info: input.info }),
                            privateKey: bob,
                        },
                        { info: additionalData }
                    )
                )
        )
    ),
    call('generateEd25519PublicKey', { privateKey: key }, async (build, input) =>
        toHex(build.generateEd25519PublicKey(input.privateKey))
    ),
    // Whether the signature is the original data's, as its bytes can differ each time
    call('signEd25519', { data, privateKey: key }, async (build, input) =>
        NodeEd25519.verifyEd25519({
            data,
            publicKey: ed25519PublicKey,
            signature: await build.signEd25519(input),
        })
    ),
    call(
        'verifyEd25519',
        { data, publicKey: ed25519PublicKey, signature: ed25519Signature },
        async (build, input) => build.verifyEd25519(input)
    ),
    call('open', { sealed, info: additionalData, privateKey: bob }, async (build, input) =>
        toHex(build.open(input, { info: input.info }))
    ),
];

// Not `slice()`, which for a `Buffer`, as some inputs are, shares its memory
const copyInputs = (inputs: Inputs<string>): Inputs<string> =>
    Object.fromEntries(
        Object.entries(inputs).map(([name, bytes]) => [name, new Uint8Array(bytes)])
    );

suite('Inputs changed once a function is called', () => {
    for (const [buildName, build] of Object.entries(builds)) {
        for (const { name, inputs, run } of calls) {
            test(`${buildName} ${name} uses the bytes it was called with`, async () => {
                const expected = await run(build, inputs);
                for (const input of Object.keys(inputs)) {
                    const copies = copyInputs(inputs);
                    const result = run(build, copies);
                    copies[input]!.fill(0);
                    await expect(result, input).to.eventually.equal(expected);
                }
            });
        }
    }
});

/**
 * What a call gives, whether it resolves or rejects.
 *
 * @param build - which platform's functions to call
 * @param item - one of `calls`
 * @param changed - inputs to pass in place of the call's own, each as any `InputText`
 * @returns its result, or its error's class and message
 */
const outcome = async (
    build: Build,
    item: Call,
    changed: Readonly<Record<string, InputText>>
): Promise<{ result: unknown; name?: string; message?: string }> => {
    try {
        // `calls` types its inputs as bytes, though each can be any `InputText`
        return { result: await item.run(build, { ...item.inputs, ...changed } as Inputs<string>) };
    } catch (error) {
        const { name, message } = error as Error;
        return { result: undefined, name, message };
    }
};

/**
 * Base64 of bytes with one `=` too many, and with a bit set beyond the last byte where there is one.
 *
 * @param bytes - bytes to encode
 * @returns the text, which strict base64 would refuse
 */
const looseBase64 = (bytes: Uint8ArrayBuffer): string => {
    const text = encode(bytes, 'base64url');
    const last = text.codePointAt(-1 + text.length)!;
    // The next character of the alphabet, as the last one's lowest bits are zero
    const end = text.length % 4 === 0 ? last : last + 1;
    return `${text.slice(0, -1)}${String.fromCodePoint(end)}${'='.repeat((-text.length & 3) + 1)}`;
};

/**
 * The inputs another party sent, and the class of the error for text that isn't valid in its encoding. A signature is
 * one too, but it doesn't match, without an error.
 */
const receivedInputs: Readonly<Record<string, string>> = {
    encrypted: 'IsoCryptoDecryptionError',
    iv: 'IsoCryptoDecryptionError',
    sealed: 'IsoCryptoDecryptionError',
};

/**
 * Calls a function with text that isn't valid in its encoding as one of its inputs, and expects it to be refused.
 *
 * @param build - which platform's functions to call
 * @param item - one of `calls`
 * @param input - which input to replace
 * @param text - what to pass for it
 * @param encoding - unsafe encoding that reads it, which the message has to name
 */
const expectRefused = async (
    build: Build,
    item: Call,
    input: string,
    text: InputText,
    encoding: string
): Promise<void> => {
    const { result, name, message } = await outcome(build, item, { [input]: text });
    if (input === 'signature') {
        expect(result, input).to.equal(false);
        return;
    }
    expect(name, input).to.equal(receivedInputs[input] ?? 'IsoCryptoInputError');
    expect(message, input).to.include(`'${encoding}'`);
};

suite('Every input as text that is not strictly valid', () => {
    for (const [buildName, build] of Object.entries(builds)) {
        for (const item of calls) {
            test(`${buildName} ${item.name} refuses a lone surrogate, and names the encoding to pass`, async () => {
                for (const input of Object.keys(item.inputs)) {
                    for (const text of [
                        'a\u{D83C}',
                        { text: 'a\u{DF89}', encoding: 'utf8' },
                    ] as const) {
                        await expectRefused(build, item, input, text, 'unsafe-lossy-utf8');
                    }
                }
            });

            test(`${buildName} ${item.name} reads a lone surrogate as U+FFFD with unsafe-lossy-utf8`, async () => {
                const replacement = new Uint8Array([0x61, 0xef, 0xbf, 0xbd]);
                for (const input of Object.keys(item.inputs)) {
                    const expected = await outcome(build, item, { [input]: replacement });
                    for (const text of ['a\u{D83C}', 'a\u{DF89}']) {
                        expect(
                            await outcome(build, item, {
                                [input]: { text, encoding: 'unsafe-lossy-utf8' },
                            }),
                            input
                        ).to.deep.equal(expected);
                    }
                }
            });

            test(`${buildName} ${item.name} refuses loose base64, and names the encoding to pass`, async () => {
                for (const [input, bytes] of Object.entries(item.inputs)) {
                    const text = looseBase64(bytes);
                    for (const encoding of ['base64', 'base64url'] as const) {
                        await expectRefused(
                            build,
                            item,
                            input,
                            { text, encoding },
                            'unsafe-loose-base64'
                        );
                    }
                }
            });

            test(`${buildName} ${item.name} refuses hex of odd length, and names the encoding to pass`, async () => {
                for (const input of Object.keys(item.inputs)) {
                    await expectRefused(
                        build,
                        item,
                        input,
                        { text: 'abc', encoding: 'hex' },
                        'unsafe-loose-hex'
                    );
                }
            });

            test(`${buildName} ${item.name} reads hex of odd length with unsafe-loose-hex`, async () => {
                for (const input of Object.keys(item.inputs)) {
                    const expected = await outcome(build, item, {
                        [input]: new Uint8Array([0x0a, 0xbc]),
                    });
                    expect(
                        await outcome(build, item, {
                            [input]: { text: 'abc', encoding: 'unsafe-loose-hex' },
                        }),
                        input
                    ).to.deep.equal(expected);
                }
            });

            test(`${buildName} ${item.name} rejects with an IsoCryptoInputError for input that is no text`, async () => {
                // The caller's own mistake, whoever the input is from
                for (const input of Object.keys(item.inputs)) {
                    for (const value of [null, 1, {}, { text: 'ab', encoding: 'binary' }]) {
                        const { name } = await outcome(build, item, { [input]: value as never });
                        expect(name, input).to.equal('IsoCryptoInputError');
                    }
                }
            });

            test(`${buildName} ${item.name} reads loose base64 with unsafe-loose-base64`, async () => {
                const expected = await outcome(build, item, {});
                for (const [input, bytes] of Object.entries(item.inputs)) {
                    expect(
                        await outcome(build, item, {
                            [input]: { text: looseBase64(bytes), encoding: 'unsafe-loose-base64' },
                        }),
                        input
                    ).to.deep.equal(expected);
                }
            });
        }
    }
});
