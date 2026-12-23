<div style="text-align:center">

# iso-crypto

Cryptography with one API in browsers and Node.js, over WebCrypto and node:crypto, for hashing, HMAC, AES encryption (including GCM), PBKDF2 and HKDF key derivation, ECDH, messages sealed for a public key (HPKE) and Ed25519 signatures.

[![npm package](https://badge.fury.io/js/iso-crypto.svg)](https://www.npmjs.com/package/iso-crypto)
[![License](https://img.shields.io/npm/l/iso-crypto.svg)](https://github.com/JacobLey/leyman/blob/main/tools/iso-crypto/LICENSE)

</div>

Node.js and browsers both have cryptography built in, but with different APIs. Node.js has the [`node:crypto`](https://nodejs.org/api/crypto.html) module, and browsers have WebCrypto ([`crypto.subtle`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto)), which also wants every key imported as a `CryptoKey` before it will use it.

`iso-crypto` provides one async API for both, for hashing, HMAC, encryption, key derivation, ECDH, sealed messages and signatures. Package `imports` conditions pick `node:crypto` on Node.js and `crypto.subtle` in the browser, so the same code runs in both. Secrets, keys and IVs are plain `Uint8Array`s or strings, so there's no `importKey` or `CryptoKey` to deal with.

- `encrypt` defaults to AES-256-GCM, which detects tampering. `decrypt` rejects altered content or the wrong secret, and additional authenticated data can bind a ciphertext to its context.
- `hmac` signs data with a secret, and `verifyHmac` checks a signature in constant time, e.g. to verify a webhook.
- `deriveKey` makes a key from a password with PBKDF2, or from a high-entropy secret with HKDF, on both platforms.
- `eccEncrypt` and `eccDecrypt` encrypt between two parties in one call. They derive a shared secret from one party's private key and the other's public key, then encrypt with AES.
- `seal` encrypts a message with nothing but the receiver's public key, and `open` decrypts it with their private key.
- `signEd25519` signs data with a private key, and `verifyEd25519` checks the signature with the public key.
- ECC keys can be generated, and public keys compressed or decompressed, on P-256, P-384 and P-521.
- Some lower level utilities are included too, like text, hex, base64 and base64url encoding, and secure random bytes.

`encrypt` stretches its secret with a single hash, which isn't enough for a password, so derive keys from passwords with `deriveKey` first. There is no scrypt, Argon2, secp256k1 or X25519. For those, see [@noble/hashes](https://www.npmjs.com/package/@noble/hashes) and [@noble/curves](https://www.npmjs.com/package/@noble/curves).

## Contents

- [Supported Algorithms](#supported-algorithms)
  - [Hash](#hash)
  - [HMAC](#hmac)
  - [Symmetric Encryption](#symmetric-encryption)
  - [Key Derivation](#key-derivation)
  - [ECDH (Asymmetric)](#ecdh-asymmetric)
  - [Sealed Messages](#sealed-messages)
  - [Signatures](#signatures)
- [Install](#install)
- [Example](#example)
  - [Encoding](#encoding)
  - [Random](#random)
  - [Hash](#hash-1)
  - [HMAC](#hmac-1)
  - [Symmetric Encryption](#symmetric-encryption-1)
  - [Authenticated encryption with a password](#authenticated-encryption-with-a-password)
  - [ECC](#ecc)
  - [Sealed Messages](#sealed-messages-1)
  - [Signatures](#signatures-1)
- [Usage](#usage)
- [Errors](#errors)
- [Upgrading to 5.0](#upgrading-to-50)
- [Upgrading to 4.0](#upgrading-to-40)
- [Implementation Details](#implementation-details)
  - [Hashing](#hashing)
  - [Symmetric Encryption](#symmetric-encryption-2)
- [API](#api)
  - [randomBytes](#randombytessize-number)
  - [decode](#decodeinput-inputtext)
  - [encode](#encodeinput-inputtext-outputencoding-hex--base64--base64url--utf8)
  - [decodeObject](#decodeobjectinput-recordstring-string-encoding-hex--base64--base64url--utf8)
  - [encodeObject](#encodeobjectinput-recordstring-uint8array-encoding-hex--base64--base64url--utf8)
  - [hash](#hashinput-inputtext-algorithm-hash)
  - [hmac](#hmacparams--data-inputtext-secret-inputtext--options--hash-hashalgorithm-)
  - [verifyHmac](#verifyhmacparams--data-inputtext-secret-inputtext-signature-inputtext--options--hash-hashalgorithm-)
  - [deriveKey](#derivekeyparams--secret-inputtext-salt-inputtext--options-pbkdf2options--hkdfoptions)
  - [decrypt](#decryptparams--encrypted-inputtext-iv-inputtext-secret-inputtext--options--hash-hash-encryption-encryption-)
  - [encrypt](#encryptparams--data-inputtext-secret-inputtext--options--hash-hash-encryption-encryption-)
  - [generateEccPrivateKey](#generateeccprivatekeycurve-curve)
  - [generateEccPublicKey](#generateeccpublickeyprivatekey-inputtext-curve-curve)
  - [compressEccPublicKey](#compresseccpublickeypublickey-inputtext-curve-curve)
  - [decompressEccPublicKey](#decompresseccpublickeypublickey-inputtext-curve-curve)
  - [eccEncrypt](#eccencryptparams--data-inputtext-privatekey-inputtext-publickey-inputtext--options--curve-curve-encryption-encryption-)
  - [eccDecrypt](#eccdecryptparams--encrypted-inputtext-iv-inputtext-privatekey-inputtext-publickey-inputtext--options--curve-curve-encryption-encryption-)
  - [seal](#sealparams--data-inputtext-publickey-inputtext--options--info-inputtext-)
  - [open](#openparams--sealed-inputtext-privatekey-inputtext--options--info-inputtext-)
  - [generateEd25519PrivateKey](#generateed25519privatekey)
  - [generateEd25519PublicKey](#generateed25519publickeyprivatekey-inputtext)
  - [signEd25519](#signed25519params--data-inputtext-privatekey-inputtext-)
  - [verifyEd25519](#verifyed25519params--data-inputtext-publickey-inputtext-signature-inputtext-)
- [Types](#types)
  - [InputText](#inputtext)
  - [Hash](#hash-2)
  - [Encryption](#encryption)
  - [Curve](#curve)

## Supported Algorithms

### Hash

- ✅ sha1
- ✅ sha256
- ✅ sha384
- ✅ sha512

### HMAC

- ✅ hmac-sha1
- ✅ hmac-sha256
- ✅ hmac-sha384
- ✅ hmac-sha512

### Symmetric Encryption

- ✅ aes-128-cbc
- ⚠️ aes-192-cbc (deprecated)
- ✅ aes-256-cbc
- ✅ aes-128-ctr
- ⚠️ aes-192-ctr (deprecated)
- ✅ aes-256-ctr
- ✅ aes-128-gcm
- ✅ aes-256-gcm

Only GCM is authenticated: it detects a change to the content, and `decrypt` rejects. CBC and CTR are there for data and systems that already use them. With either, whoever can change the content can change what it decrypts to, and with CBC, whoever can send content to be decrypted and see whether its padding was valid (from an error, or the time it took) can work out the message without the key. Sign their output with `hmac`, and check the signature before decrypting, if nothing else protects it.

192-bit keys are deprecated, because Chromium-based browsers (Chrome, Edge, …) do not support them, so `aes-192-*` rejects there with an `IsoCryptoInputError`. They still work on Node.js, Firefox and Safari, so existing data stays readable, but use 128 or 256 bits for anything new. GCM only accepts 128 or 256 bits.

### Key Derivation

- ✅ PBKDF2
- ✅ HKDF

### ECDH (Asymmetric)

- ✅ prime256v1
- ✅ secp384r1
- ✅ secp521r1

### Sealed Messages

- ✅ HPKE (RFC 9180) base mode, with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and AES-256-GCM

### Signatures

- ✅ Ed25519

Browsers have had Ed25519 since Chrome and Edge 137, Firefox 129 and Safari 17 ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign#browser_compatibility)). In an older one, the functions that need it reject with an `IsoCryptoInputError`.

## Install

```sh
npm i iso-crypto
```

No dependencies or peer dependencies. Requires Node.js 22.12 or later (`engines`). Browsers use `crypto.subtle`, which they only provide in a [secure context](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts), such as a page served over HTTPS or from localhost. Without it, every function that needs it rejects with an `IsoCryptoInputError` that says so.

## Example

### Encoding

```ts
import { decode, encode } from 'iso-crypto';

const buffer: Uint8Array<ArrayBuffer> = decode('This is my text');
const encoded = encode(buffer); // 'This is my text'
```

### Random

```ts
import { randomBytes } from 'iso-crypto';

const rand: Uint8Array<ArrayBuffer> = await randomBytes(10);
```

### Hash

```ts
import { encode, hash } from 'iso-crypto';

const hashed: Uint8Array<ArrayBuffer> = await hash('This is my text');
encode(hashed, 'hex'); // 04405de6b2dcefcd85a03503cefad765a88c8083c5fede2eb7e4354e5643e2df

const customHashed: Uint8Array<ArrayBuffer> = await hash(
    { text: 'abc123', encoding: 'hex' },
    {
        algorithm: 'SHA2',
        size: 512,
    }
);
encode(customHashed, 'base64'); // 8ff0IFBTdySF86lYF23zbCfmerD9ieLgid5Ak+5pRwffOgSY8yQ78HifX0lxZ0hKHZP4uZ0Nfr9dcwZmo5Mkfw==
```

### HMAC

A webhook sender signs each request with a secret it shares with you. [Standard Webhooks](https://www.standardwebhooks.com/), for one, sends an HMAC-SHA256 of `id.timestamp.body` in base64, as `v1,<signature>` in the `webhook-signature` header:

<!-- twoslash
declare const headers: Record<'webhook-id' | 'webhook-signature' | 'webhook-timestamp', string>;
declare const body: string;
-->
```ts
import { decode, verifyHmac } from 'iso-crypto';

// The part of the secret after `whsec_` is base64
const secret = decode({ text: 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', encoding: 'base64' });

const data = `${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`;

const isSignature = async (text: string): Promise<boolean> => {
    try {
        return await verifyHmac({ data, secret, signature: { text, encoding: 'base64' } });
    } catch {
        // Not base64
        return false;
    }
};

// The header can carry several signatures, separated by spaces, as when the sender changes its secret. Any may match.
const signatures = headers['webhook-signature'].split(' ').filter(text => text.startsWith('v1,'));
const matches = await Promise.all(signatures.map(async text => isSignature(text.slice(3))));
const isValid = matches.includes(true);
```

Check the timestamp is recent as well, or an old request can be replayed. To sign instead, `hmac` returns the signature:

```ts
import { encode, hmac } from 'iso-crypto';

const signature: Uint8Array<ArrayBuffer> = await hmac({ data: 'This is my text', secret: 'Super duper secret' });
encode(signature, 'hex');
```

### Symmetric Encryption

```ts
import { decrypt, encode, encrypt } from 'iso-crypto';

const secret = 'Super duper secret password';

const encrypted = await encrypt({
    data: 'This is my message',
    secret,
});
const decrypted = encode(await decrypt({
    ...encrypted,
    secret,
})); // 'This is my message'

const customAlgEncrypted = await encrypt(
    {
        data: 'This is my response',
        secret,
    },
    {
        hash: { algorithm: 'SHA1' },
        encryption: {
            cipher: 'AES',
            size: 128,
            mode: 'CBC',
        },
    }
);
const customAlgDecrypted = encode(await decrypt(
    {
        ...customAlgEncrypted,
        secret,
    },
    {
        hash: { algorithm: 'SHA1' },
        encryption: {
            cipher: 'AES',
            size: 128,
            mode: 'CBC',
        },
    }
)); // 'This is my response'
```

### Authenticated encryption with a password

```ts
import { decrypt, deriveKey, encrypt, randomBytes } from 'iso-crypto';

// Store the salt alongside the encrypted data
const salt = await randomBytes(16);
const key = await deriveKey({ secret: 'correct horse battery staple', salt });

// The key is already the right size, so skip hashing it
const encrypted = await encrypt({ data: 'This is my message', secret: key }, { hash: 'raw' });

// Rejects if `encrypted` was altered, or the key is wrong
const decrypted = await decrypt({ ...encrypted, secret: key }, { hash: 'raw' });
```

### ECC

```ts
import { eccDecrypt, eccEncrypt, encode, generateEccPrivateKey, generateEccPublicKey } from 'iso-crypto';

const anne: Uint8Array<ArrayBuffer> = await generateEccPrivateKey();
const bob: Uint8Array<ArrayBuffer> = await generateEccPrivateKey();

// Both directions use the same key, so say which one a message is for
const fromAnneEncrypted = await eccEncrypt(
    {
        data: 'Hello, would you like a cup to tea?',
        privateKey: anne,
        publicKey: generateEccPublicKey(bob),
    },
    { additionalData: 'anne to bob' }
);
const fromAnneDecrypted = encode(await eccDecrypt(
    {
        ...fromAnneEncrypted,
        // The key Bob knows to be Anne's, rather than the one that came with the message
        publicKey: generateEccPublicKey(anne),
        privateKey: bob,
    },
    { additionalData: 'anne to bob' }
)); // 'Hello, would you like a cup to tea?'

const fromBobEncrypted = await eccEncrypt(
    {
        data: 'I am more of a coffee drinker myself',
        privateKey: bob,
        publicKey: generateEccPublicKey(anne),
    },
    {
        additionalData: 'bob to anne',
        encryption: {
            cipher: 'AES',
            size: 128,
            mode: 'GCM',
        },
    }
);
const fromBobDecrypted = encode(await eccDecrypt(
    {
        ...fromBobEncrypted,
        publicKey: generateEccPublicKey(bob),
        privateKey: anne,
    },
    {
        additionalData: 'bob to anne',
        encryption: {
            cipher: 'AES',
            size: 128,
            mode: 'GCM',
        },
    }
)); // 'I am more of a coffee drinker myself'
```

### Sealed Messages

`seal` encrypts a message for someone when all you have is their public key. It doesn't tell them who sent it, because anyone with that key can seal a message. If they need to know, [sign it](#signatures-1) as well.

```ts
import { encode, generateEccPrivateKey, generateEccPublicKey, open, seal } from 'iso-crypto';

const bob = await generateEccPrivateKey();
const bobPublic = generateEccPublicKey(bob);

const sealed: Uint8Array<ArrayBuffer> = await seal(
    { data: 'The parcel is at the back door', publicKey: bobPublic },
    { info: 'parcels v1' }
);
const message = encode(await open(
    { sealed, privateKey: bob },
    { info: 'parcels v1' }
)); // 'The parcel is at the back door'
```

`info` says what the message is for. It is neither secret nor part of the output, and `open` rejects unless it is given the same value, so a message sealed for one purpose isn't accepted for another.

Use `seal` for anything new. Each message has a key of its own, so there is no limit to how many you send, and the sender has no key that could leak and open them. Use `eccEncrypt` to work with data it already encrypted, or between two parties who already know each other's public keys and want to know that a message came from one of the two.

Neither one stops a message from being delivered twice, so have the receiver remember an ID where a repeat would do harm. Whoever gets the receiver's private key can open every message sealed for it, past ones included.

### Signatures

Whoever can check an HMAC has its secret, so could have made it too. A signature is made with a private key only you have, and anyone can check it with your public key:

```ts
import { generateEd25519PrivateKey, generateEd25519PublicKey, signEd25519, verifyEd25519 } from 'iso-crypto';

const anne = await generateEd25519PrivateKey();
const annePublic = await generateEd25519PublicKey(anne);

const data = 'Anne owes Bob a cup of tea';
const signature: Uint8Array<ArrayBuffer> = await signEd25519({ data, privateKey: anne });

const isValid = await verifyEd25519({ data, publicKey: annePublic, signature });
```

The same data can have a different signature each time, as it does in Safari. They all verify, but don't use a signature as an ID, or compare it with another.

Use one private key to sign and another for `open` or `eccDecrypt`. Both can be 32 bytes, so passing the wrong one isn't an error.

To sign a message you seal, sign the data together with the receiver's public key, then seal the data and the signature. Without that key, the receiver could seal your signed message for someone else, as if you had sent it to them.

## Usage

iso-crypto is an ESM module. That means it _must_ be `import`ed. To load from a CJS module, use dynamic import `const { eccEncrypt } = await import('iso-crypto');`.

Most cryptographic methods return instances of [`Uint8Array`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array), instead of strings. Encode them as text with `encode`, as in `encode(result, 'hex')`. They are plain `Uint8Array`s on Node.js as well, rather than a [`Buffer`](https://nodejs.org/api/buffer.html), so `result.toString('hex')` ignores its argument and gives `1,2,3`. Each is on memory of its own: nothing else is in `result.buffer`, and writing to a result never changes what you passed in. So wiping a key means wiping every copy you hold.

Any method that takes input "text" (`InputText`, see [Types](#types)) allows 3 formats:

- string - inferred as `UTF8` encoding
- Uint8Array - "raw" encoding, from any realm (an iframe's or a `node:vm` context's, as well as the page's own), and any subclass such as Node.js's `Buffer`
- { text: string; encoding: string } - text with a custom encoding
  - Supported encodings: `hex`, `base64`, `base64url`, `utf8`

Text has to be valid in its encoding, and every function refuses it with an `IsoCryptoInputError` when it isn't. For `utf8`, that is text with a lone surrogate: half of the pair that JavaScript stores an emoji as, left behind when a string is cut in the middle of one. It has no UTF-8. If you cut text before you pass it in, cut between code points (`[...title].slice(0, 100).join('')`), or call `toWellFormed()` on it, which puts U+FFFD (`�`) in place of the half.

For `base64` and `base64url`, it is text with the wrong amount of padding (no padding at all is fine), or whose last character has bits set beyond the last whole byte. Those bits aren't part of the data, so ignoring them would make several texts the same bytes. ASCII whitespace is ignored, and either name accepts the characters of both alphabets.

Three more encodings read what these refuse, as iso-crypto 4 did, for data that depends on it: `unsafe-lossy-utf8`, `unsafe-loose-base64` and `unsafe-loose-hex` (see [Upgrading to 5.0](#upgrading-to-50)).

A `Uint8Array` input must be typed `Uint8Array<ArrayBuffer>`. That is what `new Uint8Array(n)`, `decode` and every iso-crypto output give you, and what `subarray()` of them gives, so outputs pass straight back in. A value typed as a plain `Uint8Array` (`Uint8Array<ArrayBufferLike>`) is a type error, because it could be backed by a `SharedArrayBuffer`, which Web Crypto refuses. `node:crypto` accepts one, so both builds check every input and throw an `IsoCryptoInputError` for bytes a `SharedArrayBuffer` backs, from any realm, before Node.js or Web Crypto sees them. So annotate variables as `Uint8Array<ArrayBuffer>`, as the examples do, or leave the type to be inferred.

Bytes backed by a resizable `ArrayBuffer` (`new ArrayBuffer(n, { maxByteLength })`) throw an `IsoCryptoInputError` too, as Web Crypto refuses them where `node:crypto` accepts them, and so do bytes backed by a detached `ArrayBuffer`, whose memory was transferred away (by `postMessage`, `structuredClone` or `transfer()`), as they have no bytes left to read. Copy resizable bytes to a new `Uint8Array` to pass them in. Every check reads a `Uint8Array` by its internal slots, as Node.js and Web Crypto do, so a `buffer`, `byteLength` or `Symbol.toStringTag` the array, its buffer or its subclass defines is ignored.

Every function reads its inputs before it returns, asynchronous ones included, and copies the bytes it still needs after that, as Web Crypto does. So a key can be wiped (`key.fill(0)`), or a buffer reused, as soon as the function has been called, without waiting for its promise.

Algorithm options are literal types. An options object declared on its own widens `'AES'` to `string` and `128` to `number`, which is a type error when passed in. Annotate it (`const encryption: Encryption = { ... }`), add `as const`, or write it inline in the call. The `Sizes`, `Ciphers`, `Modes` and `Algorithms` enums are exported and accepted in place of the literals.

Any method that performs hashing can take the Hash algorithm as an option. The default algorithm is `SHA256`. In any case where hashing _should not_ be used, because the secret is already a random key of the right size, declare the `raw` option.

e.g.

```ts
import { encrypt, randomBytes } from 'iso-crypto';

// AES-256 takes a key of 32 bytes
const key = await randomBytes(32);

await encrypt(
    {
        data: 'My message',
        secret: key,
    },
    {
        hash: 'raw',
    }
);
```

Any method that performs symmetric encryption can take the encryption algorithm as an option. The default algorithm is `aes-256-gcm` (`{ cipher: 'AES', size: 256, mode: 'GCM' }`). Before iso-crypto 3 it was `aes-256-ctr`, see [Upgrading to 3.0](#upgrading-to-30).

Similarly the default ECC algorithm is `prime256v1` (`{ curve: 'p256' }`).

Many algorithms require keys of a fixed size. The general approach is to hash the input, then adjust the bytes to fit: a hash longer than the key is stripped from its beginning. A hash shorter than the key is refused, and so is a raw key of any other size, since padding silently weakens the key.

It is important to note that encryption _IS NOT_ the same as compression. In fact encryption methods will generally be slightly larger than the original input.

Ideally any cryptographic output should have statistically uniform distribution of their outputs. That means every byte in the output is equally likely to be `00` as it is `FF`, and everything in between.

As such, if you intend to combine encryption with compression, it is important to apply compression _before_ encryption, to take advantage of repeated and common patterns in the input.

Many methods in this module deal with "private" or "secret" values. Proper handling of those values are not explicitly covered by this module. Make sure you understand how to securely transfer and access these values before deploying encryption in production, as improper handling and data leaks can effectively render even the most secure encryption algorithms moot.

## Errors

Every failure throws, or rejects with, one of two classes. Node.js and every browser throw the same class with the same message:

- `IsoCryptoInputError`: input iso-crypto can't use: an option outside its type (a hash, encryption, curve, encoding or key derivation algorithm it doesn't support, or a `randomBytes` size that isn't a number), params or options that aren't an object (such as `null` or an array), input that isn't `InputText` (bytes backed by a `SharedArrayBuffer`, or a resizable or detached `ArrayBuffer`, among it), invalid hex or base64, text or bytes that aren't valid UTF-8, an IV of the wrong size, additional data outside GCM, a key size, iteration count or byte count out of range, a hash shorter than the key, AES-192 or Ed25519 where the platform lacks it, a raw or Ed25519 key of the wrong size, an empty secret, a private key outside the curve's range, a public key that isn't a point on the curve, a public key that isn't a compressed or uncompressed key for the curve (one in hybrid form among them), or any input in a browser page that isn't a secure context.
- `IsoCryptoDecryptionError`: content that doesn't decrypt: GCM content, IV, secret or additional data that differ from what was encrypted, GCM content shorter than its tag, CBC content that isn't whole blocks or has invalid padding, or bytes that aren't a message sealed for the private key and `info` that `open` is given, whichever part of them is wrong.

Both extend `IsoCryptoError`, which extends `Error`, so `instanceof IsoCryptoError` catches either. Messages say what was wrong without repeating the input, so they never contain a key or secret.

When Node.js or Web Crypto refused the input, its error is the `cause`. It is there for debugging: its class and message differ between platforms, and between browsers, so don't branch on it. A failure iso-crypto finds itself has no `cause`.

<!-- twoslash
declare const encrypted: Uint8Array<ArrayBuffer>;
declare const iv: Uint8Array<ArrayBuffer>;
declare const secret: string;
-->
```ts
import { decrypt, IsoCryptoDecryptionError } from 'iso-crypto';

const decrypted = await decrypt({ encrypted, iv, secret }).catch((error: unknown) => {
    if (error instanceof IsoCryptoDecryptionError) {
        // Tampered with, or the wrong secret
        return null;
    }
    throw error;
});
```

`verifyHmac` and `verifyEd25519` resolve `false` for a signature that doesn't match, and only reject for input they can't use. An option outside its type, such as an unknown hash name from untyped code or a cast, is checked like any other input: it throws an `IsoCryptoInputError`, or rejects with one from a function that returns a promise, not whatever the platform throws. So do params or options that aren't an object, such as `null` or an array, where JavaScript's own `TypeError` would differ between engines. Options of `undefined` are no options, as when they're left out.

## Upgrading to 5.0

Everything iso-crypto 4 encrypted, hashed, signed or encoded can still be read. The changes that are easiest to miss come first:

| What changed                                                                                 | Who notices                                                                                                 | The way back                                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| [Outputs are plain `Uint8Array`s](#outputs-are-plain-uint8arrays)                            | On Node.js, `result.toString('hex')`, which gives `1,2,3`                                                   | Import from `iso-crypto/unsafe-buffer-outputs` |
| [Text and bytes have to be valid UTF-8](#text-and-bytes-have-to-be-valid-utf-8)              | Text cut inside an emoji, and `encode` of a hash without an encoding                                        | The encoding `unsafe-lossy-utf8`               |
| [Base64 has to be padded right, or not at all](#base64-has-to-be-padded-right-or-not-at-all) | Base64 from another system that pads it wrongly, or that was cut short                                      | The encoding `unsafe-loose-base64`             |
| [Hex needs an even number of characters](#hex-needs-an-even-number-of-characters)            | Hex that was cut short, and `number.toString(16)`                                                           | The encoding `unsafe-loose-hex`                |
| [An empty secret is refused](#an-empty-secret-is-refused)                                    | `secret: process.env.KEY ?? ''` where `KEY` isn't set                                                       | The option `unsafeEmptySecret: true`           |
| [AES-CBC and AES-CTR need a key that fits](#aes-cbc-and-aes-ctr-need-a-key-that-fits)        | Keys passed with `hash: 'raw'` that aren't the key's size, and SHA1 with a larger key, both with CBC or CTR | The option `unsafeFitKey: true`                |

### Outputs are plain `Uint8Array`s

On Node.js, many outputs were a `Buffer`, though the types said `Uint8Array`: those of `hash`, `hmac`, `randomBytes`, `generateEccPrivateKey`, `generateEccPublicKey`, `generateEd25519PrivateKey` and `signEd25519`, the `iv` of `encrypt` and `eccEncrypt`, and the `publicKey` of `eccEncrypt`. Code that treated one as a `Buffer` broke in the browser, where it never was. Now every output is a plain `Uint8Array` on both.

**Look for `toString('hex')` first, because it doesn't throw.** It gives `1,2,3` in place of `010203`, and `toString('base64')` the same, which your code may go on to store or compare. TypeScript reports these calls, so look in JavaScript, and wherever there is a cast or an `any`. These change without an error as well:

- `String(result)` and `${result}` give `1,2,3` too, where a `Buffer` gave its bytes as UTF-8
- `JSON.stringify(result)` gives `{"0":1,"1":2}`, where a `Buffer` gave `{"type":"Buffer","data":[1,2]}`
- `result.slice()` is a copy, where a `Buffer`'s was a view of the same memory

`encode` gives the text on both platforms:

```ts
import { encode, hash } from 'iso-crypto';

const hashed = await hash('This is my text');
encode(hashed, 'hex'); // 04405de6b2dcefcd85a03503cefad765a88c8083c5fede2eb7e4354e5643e2df
```

Every output is also on memory of its own. `decode` of bytes, `hash` with `'raw'`, and `compressEccPublicKey` or `decompressEccPublicKey` of a key already in that form returned the memory they were given, so writing to one changed the other. If you wiped a key by wiping such a result, wipe both now.

To keep the `Buffer`s while you migrate, import from `iso-crypto/unsafe-buffer-outputs`:

```ts
import { hash } from 'iso-crypto/unsafe-buffer-outputs';
```

It returns a `Buffer` on Node.js for each output that was one in iso-crypto 4, and is the same as `iso-crypto` in the browser. That is why it is `unsafe`: code that relies on it only works on Node.js. For one result, `Buffer.from(result.buffer)` makes a `Buffer` on the same memory.

### Text and bytes have to be valid UTF-8

Text cut by its length can end in half of an emoji, which has no UTF-8 (a lone surrogate, to JavaScript). It was read with U+FFFD (`�`) in its place, so two passwords that differed only there gave the same key. `encode(bytes)` wrote U+FFFD in the same way for bytes that aren't UTF-8. Either way, what was there got lost without an error. Both now throw an `IsoCryptoInputError`. You are affected if you:

- cut text before you pass it in. `hash(title.slice(0, 100))` throws for a title with an emoji in just that place, and works for every other, so your tests may not have a case of it. Look for `slice`, `substring` and length limits on text that reaches iso-crypto.
- have a password, or any other stored text, that was cut like that.
- call `encode` without an encoding on a hash, a key or encrypted data. The text it gave couldn't be turned back into the bytes, so use `'hex'` or `'base64'`.
- call `encode` on what CBC or CTR decrypted with the wrong key, as when printing it.

For text you cut, any of these works:

```ts
import { hash } from 'iso-crypto';

const title = 'Party 🎉 tonight';
await hash([...title].slice(0, 7).join('')); // Cut between code points, so the emoji stays whole

const cut = title.slice(0, 7); // Half of the emoji
await hash(cut.toWellFormed()); // The same hash as iso-crypto 4 gave
await hash({ text: cut, encoding: 'unsafe-lossy-utf8' }); // Also the same hash
```

The encoding `'unsafe-lossy-utf8'` does what `'utf8'` did in iso-crypto 4, for every input and for the output of `encode`. `decodeObject` and `encodeObject` take it too. With it, a password gives the same key as before, so what it encrypted still decrypts:

<!-- twoslash
declare const encrypted: Uint8Array<ArrayBuffer>;
declare const iv: Uint8Array<ArrayBuffer>;
declare const password: string;
-->
```ts
import { decrypt } from 'iso-crypto';

const secret = { text: password, encoding: 'unsafe-lossy-utf8' } as const;
await decrypt({ encrypted, iv, secret });
```

It is `unsafe` because different text can be the same bytes, and different bytes the same text.

### Base64 has to be padded right, or not at all

`decode` accepted any number of `=`, and ignored bits set beyond the last whole byte, so `q8E=`, `q8E` and `q8F===` were all the same two bytes. That is a problem where the text itself is compared or stored: a revoked token could be changed to another text of the same bytes, and no longer be found in the list. Now `q8E=` and `q8E` are accepted, and `q8F===` throws an `IsoCryptoInputError`.

Everything `encode` wrote, in any version, is still accepted. You are affected if you read base64 from another system that pads it wrongly, or text that was cut short or edited by hand, whether it is data, a key, or a signature for `verifyHmac` or `verifyEd25519`.

The encoding `'unsafe-loose-base64'` reads it as the same bytes as before, in either alphabet, for any input of any function. `encode` never writes such text, so it doesn't take that encoding. If you have some stored, read it once and write it back:

```ts
import { encode } from 'iso-crypto';

const stored = 'q8F===';
const strict = encode({ text: stored, encoding: 'unsafe-loose-base64' }, 'base64'); // 'q8E='
```

### Hex needs an even number of characters

A byte is two hex characters, but `hex` used to accept any number of them, and read `abc` as `0abc`. Text of an odd length has nearly always lost a character, and every byte then comes out wrong. Such text now throws an `IsoCryptoInputError`. Upper and lower case are both still accepted.

`encode` always writes two characters per byte, so its output is not affected. `number.toString(16)` isn't padded, so it can have an odd length: about 1 time in 16 for a private key of p256. Pad it, as in `key.toString(16).padStart(64, '0')`.

The encoding `'unsafe-loose-hex'` reads such text as before, with a `0` in front, for any input of any function. `encode` doesn't take it:

```ts
import { decode } from 'iso-crypto';

decode({ text: 'abc', encoding: 'unsafe-loose-hex' }); // The bytes 0a and bc
```

### An empty secret is refused

`encrypt`, `decrypt` and `deriveKey` used to accept an empty secret, unlike `hmac`. It is nearly always a setting that is missing in one environment, and everything encrypted there could be read by anyone, since the key of an empty secret is the same for everyone. Now all three reject with an `IsoCryptoInputError`.

If this stops an environment that seemed to work, its data was never protected. To read it, pass `unsafeEmptySecret: true`, then encrypt it again with a real secret:

<!-- twoslash
declare const encrypted: Uint8Array<ArrayBuffer>;
declare const iv: Uint8Array<ArrayBuffer>;
-->
```ts
import { decrypt } from 'iso-crypto';

await decrypt({ encrypted, iv, secret: '' }, { unsafeEmptySecret: true });
```

### AES-CBC and AES-CTR need a key that fits

AES-256 takes a key of 32 bytes. With CBC and CTR, `encrypt` used to take a raw key of any size and make it fit: a key of 1 byte became 31 zeros and that byte, which anyone can guess, and a key that was too long lost its first bytes without a word. A SHA1 hash, of 20 bytes, was filled up with zeros too. GCM always refused such keys. Now CBC and CTR do as well, with an `IsoCryptoInputError`.

Nothing changes with the default encryption, which is GCM, or with a hash at least as long as the key, as the default SHA256 always is. `eccEncrypt` and `eccDecrypt` make their own key and need no option.

To read data already encrypted with such a key, pass `unsafeFitKey: true`, then encrypt it again with a key that fits, from `deriveKey` for example. GCM refuses the option.

<!-- twoslash
declare const encrypted: Uint8Array<ArrayBuffer>;
declare const iv: Uint8Array<ArrayBuffer>;
declare const secret: Uint8Array<ArrayBuffer>;
-->
```ts
import { decrypt } from 'iso-crypto';

await decrypt(
    { encrypted, iv, secret },
    { encryption: { cipher: 'AES', size: 256, mode: 'CTR' }, hash: 'raw', unsafeFitKey: true }
);
```

## Upgrading to 4.0

- **Errors are iso-crypto's own classes** (see [Errors](#errors)). They used to be whatever Node.js or Web Crypto threw, which differed between the two, so code that checks an error's class or message needs updating. The platform's error, where there was one, is now the `cause`:

  | Failure                                                                | iso-crypto 3                                                                                      | iso-crypto 4               |
  | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------- |
  | Invalid hex, additional data outside GCM                               | `TypeError`                                                                                       | `IsoCryptoInputError`      |
  | Invalid base64                                                         | `DOMException` `InvalidCharacterError`                                                            | `IsoCryptoInputError`      |
  | Key size, iterations, HKDF size or `randomBytes` size out of range     | `RangeError`                                                                                      | `IsoCryptoInputError`      |
  | A hash shorter than a GCM key                                          | `RangeError`                                                                                      | `IsoCryptoInputError`      |
  | An IV of the wrong size                                                | Node.js `TypeError`, Web Crypto `OperationError`                                                  | `IsoCryptoInputError`      |
  | AES-192 in Chromium                                                    | Chromium's `DOMException`                                                                         | `IsoCryptoInputError`      |
  | Raw key of the wrong size, empty HMAC secret, private key out of range | `RangeError`                                                                                      | `IsoCryptoInputError`      |
  | Public key off the curve                                               | `Error`, Node.js `Error`, or Web Crypto `DataError`                                               | `IsoCryptoInputError`      |
  | GCM content that fails authentication                                  | Node.js `Error` ("Unsupported state or unable to authenticate data"), Web Crypto `OperationError` | `IsoCryptoDecryptionError` |
  | GCM content shorter than its tag                                       | `DOMException` `OperationError`                                                                   | `IsoCryptoDecryptionError` |
  | CBC content that isn't whole blocks, or has invalid padding            | Node.js `Error` (`ERR_OSSL_*`), Web Crypto `OperationError`                                       | `IsoCryptoDecryptionError` |

  To keep iso-crypto 3's errors while you migrate, import from `iso-crypto/unsafe-legacy-errors` instead of `iso-crypto`. It has the same exports, and its functions throw iso-crypto 3's errors. Where its two builds differed, they throw what Node.js threw, so a `RangeError` for input iso-crypto 3 accepted in the browser. An option outside its type, which iso-crypto 3 didn't check, throws a `TypeError`. For what [iso-crypto 5 refuses](#upgrading-to-50), they throw a `RangeError` for a key or secret, and a `TypeError` for text and bytes. Functions iso-crypto 3 didn't have (`seal`, `open` and those for Ed25519) throw an `IsoCryptoError` from there too. Its outputs are plain `Uint8Array`s:

  ```ts
  import { decrypt, encrypt } from 'iso-crypto/unsafe-legacy-errors';
  ```

  It changes only the modules that import it, not another package's use of iso-crypto. It is `unsafe` because those errors differ between Node.js and browsers, so code that relies on them behaves differently on each. It is meant for migrating, not for new code.

The [changelog](https://github.com/JacobLey/leyman/blob/main/tools/iso-crypto/CHANGELOG.md#300) has the notes for 3.0, which changed the default encryption.

## Implementation Details

These are far from thorough explanations of cryptographic functions, but hopefully serve as enough to justify design decisions and explain method interfaces.

### Hashing

Hashing algorithms are a "one way" programs, that output a fixed-size buffer that is effectively random for a given input. Re-hashing the same input with the algorithm _always_ returns the same output, but given the output it is virtually impossible to guess a valid input. Similarly it is virtually impossible to "guess" the output without fully applying the algorithm.

### Symmetric Encryption

Symmetric encryption algorithms take a message (a.k.a. `data`) and a "key" (a.k.a. `secret`) and produce a seemingly random output that represents that message. This output is effectively safe to expose publicly, as the original message is cryptographically hidden.

The same key (this is what makes it "symmetric") can then be used decrypt the output and retrieve the original message.

The key length is specified by the algorithm (e.g. `aes-256-ctr` requires 32 bytes), which may not necessarily match the actual length of the secret provided. Similarly the provided secret may not have "uniform distribution" of bytes (e.g. `Password123` only has bytes between `30`-`7A`). To mediate, the secret is hashed, and the hash has bytes removed from its beginning to match. A single hash is not enough for passwords: derive the key with `deriveKey` and pass it with `{ hash: 'raw' }`.

These algorithms also require an effectively random "Initialization Vector" (a.k.a. `iv`). This buffer is not necessarily private, but it must not be known ahead of time, and should never be reused. Encryption methods in `iso-crypto` will generate this `iv` internally from a random number generator (see `randomBytes`) and exposed in the output alongside the encrypted data.

With GCM, an IV used twice with one key gives away both messages, and lets anyone forge others. The IV is 12 random bytes, so two are only likely to be the same after a very large number of messages. NIST's limit is 2^32 messages (about 4 billion) for one key ([SP 800-38D, section 8.3](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf)). Well before that, change the key, or derive one for each user or file with `deriveKey` and HKDF.

Given that the same secret it used to both encrypt and decrypt a message, it is not appropriate for sending messages between multiple parties. Instead, it should be used only in cases where the data is being stored/transferred by an untrusted third party and then re-read by original party (e.g. storing sensitive files on a third party server).

### Asymmetric Encryption

Asymmetric encryption differs from Symmetric encryption in regards to the "secret". In Asymmetric encryption, messages are secured with both a private key (known only to one party, treated as secret) and a public key (derived from a private key. Safe, if not encouraged, to share publicly).

#### ECDH

Presently, the only form of asymmetric encryption implemented by this module is Elliptic Curve Diffie-Hellman (ECDH).

##### How ECC works

Without going into extreme details of curve mathematics, the algorithm is based on points on curve. "Adding" (for simplicity, traditional mathematical terms/symbols are used, but the logic itself is _not_ as trivial as traditional addition) points on a curve is a straightforward equation. "Multiplying" a point can only be achieved by adding the original point N times, which can be simplified into binary logic (doubling + adding). These new points also lie on the curve (and are therefore verifiable).

For example `P1 * 10` can be simplified as `P1 * ((8 * 1) + (4 * 0) + (2 * 1) + (1 * 0))` -> `P1 * 8 + P1 * 2`. Note that `P1 * 2` can be rewritten as `P1 + P1` (straightforward) and `P1 * 4` can be rewritten as `P2 = P1 * 2; P2 * 2` (re-using a cached value). As such, multiplying a Point can be solved in `O(log(n))` time (multiplying by 2^256 takes ~ 256 "steps") which is very acceptable.

Given the complication of multiplication, there is no known "division" operator in ECC. As such, an algorithm can agree on an original point on a curve. Then the "private key" is simply a random number between the curves "domain" (`prime256v1` domain is between 0 and 2^256). The "public key" is the resulting point on the curve after multiplication.

A public key technically represents a point (both X and Y coordinates). However, since the equation for the curve is known, it is possible to provide _only_ the X coordinate, and a single byte indicating whether the associated Y coordinate is odd or even. This is known as the "compressed" form of a public key.

Given one parties public key (a point), and another's private key (an integer), these can _again_ be multiplied to produce a "shared secret". Due to the communicative properties of addition/multiplication, both combinations of PublicA * PrivateB AND PrivateA * PublicB produces the _same_ shared secret.

#### Implementation

This module focuses on the point mathematics required by ECC (relying on native modules as much as possible). Once a shared secret can be calculated, encryption is performed by the symmetric encryption algorithms provided by this module.

With GCM, the AES key is derived from the shared secret with HKDF-SHA256 (no salt, with `iso-crypto ECDH <curve> AES-<size>-GCM` as the `info`). The shared secret is a curve coordinate rather than uniformly random bytes, and the `info` keeps one key pair from producing the same key for two algorithms.

With CBC and CTR, the shared secret is used as the key directly (trimmed to the key size), as it always has been, so existing data stays readable without an option. No `hash` option applies to ECC encryption.

The AES key depends only on the two key pairs, so it is the same for every message between two parties, and in both directions. That has three consequences:

- A message can be sent back to its sender, or repeated to its receiver, and still decrypts. Name the sender and the receiver in `additionalData`, as in [the example](#ecc), and a message number or an ID the receiver remembers, where a repeat would do harm.
- There is no forward secrecy. Whoever gets either private key can read every message between the two, past ones included. Where that matters, make a new key pair for each session, or use [`seal`](#sealed-messages-1), whose messages the sender's key can't open.
- GCM's limit of 2^32 messages for one key counts the messages of both parties together.

`eccDecrypt` shows that a message came from someone who has the private key of the `publicKey` it is given (or the receiver's own). `eccEncrypt` returns the sender's public key with the message for convenience, but anyone can put their own there, so check that it is one you know before you trust the message to be from them.

Any public keys returned by this module will use the compressed form of a public key by default, however both forms are accepted as input. The hybrid form of ANSI X9.62 (an uncompressed key whose prefix, `06` or `07`, also gives the parity of y) is not: SEC 1 doesn't define it, and Web Crypto in Chromium and Firefox refuses it, so every function that takes a public key throws an `IsoCryptoInputError` for one on both platforms. Replace its prefix with `04` to pass it uncompressed. Each of them checks the key's form before Node.js or Web Crypto sees it, and throws an `IsoCryptoInputError` for a key in neither form, such as one with another prefix or of another curve's length.

## API

### randomBytes(size: number)

Produces a promise of Uint8Array of length `size` filled with random bytes.

`size` is from 0 to 2,147,483,647 (the most `node:crypto` returns), and a fraction is rounded down. Anything else, such as `NaN`, rejects with an `IsoCryptoInputError`.

### decode(input: InputText)

Decodes any input as Uint8Array, given the provided encoding (see `InputText`). Bytes are copied.

Throws an `IsoCryptoInputError` for text with a lone surrogate, hex text with an odd length or characters other than `0-9` and `a-f` (in either case), or text that isn't valid base64 or base64url, badly padded text among it. ASCII whitespace in base64 and base64url is ignored, so lines wrapped by MIME or PEM decode as they are.

### encode(input: InputText, outputEncoding?: 'hex' | 'base64' | 'base64url' | 'utf8')

Encodes any input (ideally as Uint8Array, but potentially as a differently encoded text) as the desired encoding.

Defaults to `UTF8`. Text keeps a leading byte order mark, so `decode` followed by `encode` gives back the same text.

Throws an `IsoCryptoInputError` for `utf8` when the bytes aren't valid UTF-8, because the text would have lost them. Hashes, keys and encrypted data almost never are, so encode those as `hex` or `base64`.

The encoding `unsafe-lossy-utf8` writes U+FFFD (`�`) in place of what isn't valid instead. Different bytes can then give the same text, and it can't be turned back into them.

### decodeObject(input: Record<string, string>, encoding?: 'hex' | 'base64' | 'base64url' | 'utf8')

Decodes each attribute in an object to `Uint8Array`. Convenience method around manually calling `decode` for each attribute.

`encoding` is the encoding of every value, and defaults to `utf8`. The result has the same keys as `input`, including optional ones, and `input` can be typed by an `interface` as well as a `type`.

```ts
import { decodeObject } from 'iso-crypto';

interface StoredField {
    encrypted: string;
    iv: string;
}
const stored: StoredField = { encrypted: '3q2+7w==', iv: 'AAECAw==' };

// { encrypted: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer> }
const { encrypted, iv } = decodeObject(stored, 'base64');
```

Potentially useful for converting serialized text (e.g. JSON containing hex-decoded data) to usable buffers.

### encodeObject(input: Record<string, Uint8Array>, encoding?: 'hex' | 'base64' | 'base64url' | 'utf8')

Encodes each attribute in an object to string. Convenience method around manually calling `encode` for each attribute.

`encoding` is the encoding of every value, and defaults to `utf8`. Pass the same one to `decodeObject` to read the result back. Raw bytes are rarely valid UTF-8, and `utf8` throws when they aren't, so use `base64` or `hex` for the output of `encrypt`, e.g. `encodeObject(await encrypt({ data, secret }), 'base64')`.

Potentially useful for serializing decoded text (JSON does not like raw Uint8Array).

### hash(input: InputText, algorithm?: Hash)

Asynchronously hashes the input, and returns the output buffer. Defaults to `SHA256` algorithm. With `'raw'` the output is a copy of the input, as bytes.

`algorithm` is `{ algorithm: 'SHA1' }` or `{ algorithm: 'SHA2', size: 256 | 384 | 512 }`.

### encrypt(params: { data: InputText; secret: InputText }, options?: { hash?: Hash; encryption?: Encryption })

Asynchronously encrypts the input using the provided algorithms (defaults to `aes-256-gcm`). Hashes the secret internally with the provided hashing algorithm (defaults to `SHA256`).

Returns both the `encrypted` data as a Uint8Array, as well as the internally generated `iv`.

Both of these properties will need to be provided to the `decrypt` method in order to decrypt the original data.

The key has to fit: with `hash: 'raw'` the secret must be exactly as long as the key (32 bytes for AES-256), and a hash must be at least that long, so SHA1 only does for AES-128. Anything else rejects with an `IsoCryptoInputError`. For CBC and CTR, the option `unsafeFitKey: true` fits the key instead, as [iso-crypto 4 did](#aes-cbc-and-aes-ctr-need-a-key-that-fits).

An empty secret [is refused](#an-empty-secret-is-refused), here and in `decrypt` and `deriveKey`, unless you pass `unsafeEmptySecret: true`.

### decrypt(params: { encrypted: InputText; iv: InputText; secret: InputText }, options?: { hash?: Hash; encryption?: Encryption })

Asynchronously decrypts the data using the provided algorithms. Make sure that these are the _same_ algorithms used to encrypt the data originally.

Both the `encrypted` + `iv` comes from the output of `encrypt`, alongside the original `secret`.

With `GCM`, the last 16 bytes of `encrypted` are the authentication tag (the same layout as Web Crypto), and `decrypt` rejects with an `IsoCryptoDecryptionError` if the content, IV or secret don't match what was encrypted. Content shorter than the tag rejects the same way, so a truncated tag never authenticates. CBC content that isn't whole blocks or has invalid padding rejects with an `IsoCryptoDecryptionError` too, and an IV of the wrong size with an `IsoCryptoInputError`.

#### Additional authenticated data

With GCM, `encrypt`, `decrypt`, `eccEncrypt` and `eccDecrypt` take an `additionalData` option: data that is authenticated but not encrypted, and not part of the output. Decryption rejects unless it is given the same value, which binds a ciphertext to its context, e.g. a record ID, so it can't be swapped into another record.

<!-- twoslash
import { decrypt, encrypt } from 'iso-crypto';
declare const data: string;
declare const secret: string;
declare const userId: string;
-->
```ts
const encryption = { cipher: 'AES', size: 256, mode: 'GCM' } as const;
const encrypted = await encrypt({ data, secret }, { encryption, additionalData: `user:${userId}` });

// Rejects if `encrypted` was stored under a different user
await decrypt({ ...encrypted, secret }, { encryption, additionalData: `user:${userId}` });
```

It also stops a message between two parties from being sent back to its sender: see [ECDH](#implementation).

Other modes don't authenticate anything, so they throw an `IsoCryptoInputError` rather than ignore it.

### hmac(params: { data: InputText; secret: InputText }, options?: { hash?: HashAlgorithm })

Asynchronously signs `data` with an HMAC built on the given hash (defaults to `SHA256`), and returns the signature, which is as long as the hash's output.

The secret can't be empty: WebCrypto refuses an empty HMAC key, so both platforms throw an `IsoCryptoInputError` for one. Secrets longer than the hash's block size are hashed first, as HMAC specifies.

### verifyHmac(params: { data: InputText; secret: InputText; signature: InputText }, options?: { hash?: HashAlgorithm })

Asynchronously checks that `signature` is the HMAC of `data`, and resolves `true` or `false`.

The comparison takes the same time however much of the signature matches (`timingSafeEqual` on Node.js, `crypto.subtle.verify` in the browser), so it can't be guessed a byte at a time. A signature of the wrong length resolves `false` rather than throwing. That check can show in the timing, but the expected length is no secret: it's the hash's output size.

The signature is decoded like any other `InputText`, so one that isn't valid in its encoding, such as invalid hex or badly padded base64, throws an `IsoCryptoInputError` rather than resolve `false`. So does an empty secret, as with `hmac`.

### deriveKey(params: { secret: InputText; salt: InputText }, options?: Pbkdf2Options | HkdfOptions)

Asynchronously derives a key of a fixed size from a secret. Use the result as the `secret` of `encrypt`/`decrypt` with `{ hash: 'raw' }`.

`salt` is a random value (e.g. `randomBytes(16)`) stored alongside whatever the key protects, so equal secrets derive different keys.

| Option       | Type                 | Default    | Description                                                                                                                                                                                                                                             |
| ------------ | -------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `algorithm`  | `'PBKDF2' \| 'HKDF'` | `'PBKDF2'` | PBKDF2 is deliberately slow, for passwords. HKDF is fast, for secrets that are already random, such as an ECDH shared secret.                                                                                                                           |
| `hash`       | `HashAlgorithm`      | SHA256     | Hash the derivation is built on: `{ algorithm: 'SHA1' }` or `{ algorithm: 'SHA2', size: 256 \| 384 \| 512 }`. Unlike `Hash`, `'raw'` is not accepted.                                                                                                   |
| `size`       | `number`             | `256`      | Size of the key in bits, a positive multiple of 8.                                                                                                                                                                                                      |
| `iterations` | `number`             | `600_000`  | PBKDF2 only. The default is [OWASP's recommendation](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2) with SHA256, and doesn't change with the `hash`. OWASP's is 220,000 with SHA512, and 1,400,000 with SHA1. |
| `info`       | `InputText`          | `''`       | HKDF only. Context for the key, so one secret can derive several unrelated keys.                                                                                                                                                                        |

Throws an `IsoCryptoInputError` for a `size` that isn't a positive multiple of 8, or `iterations` that aren't a positive integer up to 2,147,483,647 (the most `node:crypto` runs). Every option is checked against its type whatever the algorithm, so `iterations` under HKDF, or `info` under PBKDF2, still throws for `null` or a value of the wrong type, though the algorithm doesn't use it. As for every option, the default is for `undefined` (or leaving the option out) alone. HKDF derives at most 255 blocks of its hash, e.g. 65,280 bits with SHA256, and throws an `IsoCryptoInputError` for a larger `size`.

### generateEccPrivateKey(curve?: Curve)

Asynchronously generates an ECC private key as a Uint8Array.

### generateEccPublicKey(privateKey: InputText, curve?: Curve)

Generates the corresponding public key for the provided private key.

Throws an `IsoCryptoInputError` for a private key outside the curve's range, from 1 up to (but not including) the order of the curve. `eccEncrypt` and `eccDecrypt` reject such a key the same way.

### compressEccPublicKey(publicKey: InputText, curve?: Curve)

Calculates the corresponding compressed public key for the provided public key.

Returns a copy if the public key is already compressed (idempotent).

Generally available for convenience. All public keys outputted by ecc methods are compressed by default, and accept both forms as input. Throws an `IsoCryptoInputError` for a key that isn't a compressed or uncompressed key for the curve, such as one in hybrid form (see [Implementation](#implementation)). It doesn't check that the key is a point on the curve.

### decompressEccPublicKey(publicKey: InputText, curve?: Curve)

Calculate the corresponding uncompressed public key for the provided public key.

Returns a copy if the public key is already uncompressed (idempotent).

Throws an `IsoCryptoInputError` if a compressed key isn't a point on the curve, or for a key that isn't a compressed or uncompressed key for the curve, such as one in hybrid form. In the browser, `eccEncrypt` and `eccDecrypt` decompress the `publicKey` they're given, so they reject such keys the same way.

### eccEncrypt(params: { data: InputText; privateKey: InputText; publicKey: InputText }, options?: { curve?: Curve; encryption?: Encryption })

For data `eccEncrypt` already encrypted, and for two parties who know each other's public keys. For anything else, use [`seal`](#sealed-messages-1).

Asynchronously determines the shared secret between public + private key, and encrypts the data using the specified encryption algorithm (defaults to `aes-256-gcm`).

Ensure that the keys are generated using the same curve algorithm provided.

Note that the `publicKey` should be the "_receiver's_" public key, not simply the public key for the provided `privateKey` ("_sender_").

Returns both the `encrypted` + `iv` data (see `encrypt`) as well as the `publicKey` corresponding to the input `privateKey` for convenience.

### eccDecrypt(params: { encrypted: InputText; iv: InputText; privateKey: InputText; publicKey: InputText }, options?: { curve?: Curve; encryption?: Encryption })

Asynchronously decrypts the data from `eccEncrypt` using the _receiver's_ `privateKey` and the _sender's_ `publicKey`.

Ensure that the provided curve + encryption algorithm is the same as used to encrypt.

### seal(params: { data: InputText; publicKey: InputText }, options?: { info?: InputText })

Asynchronously encrypts `data` for the holder of the private key of `publicKey`, a P-256 key, compressed or uncompressed. `info` is empty by default.

Returns one byte string, 82 bytes longer than the data:

| Bytes               | Content                                                  |
| ------------------- | -------------------------------------------------------- |
| 1                   | Version, `0x01`                                          |
| 65                  | HPKE's `enc`: the message's own public key, uncompressed |
| as many as the data | Ciphertext                                               |
| 16                  | AES-GCM's tag                                            |

After the version, that is the output of [HPKE](https://www.rfc-editor.org/rfc/rfc9180) in base mode, with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and AES-256-GCM (`0x0010`, `0x0001`, `0x0002`). To open or seal messages in another language, use any HPKE library with those algorithms, and pass it the byte `0x01` followed by your `info` as HPKE's `info`, and an empty `aad`.

### open(params: { sealed: InputText; privateKey: InputText }, options?: { info?: InputText })

Asynchronously decrypts a message from `seal`, given the receiver's private key and the same `info`.

Rejects with an `IsoCryptoDecryptionError` for any message that wasn't sealed for that key and `info`, however it is wrong: altered, cut short, or of an unknown version. A private key outside the curve's range is an `IsoCryptoInputError`, and so is a message given as text that isn't valid in its encoding.

### generateEd25519PrivateKey()

Asynchronously generates an Ed25519 private key: 32 random bytes, which some libraries call the seed.

### generateEd25519PublicKey(privateKey: InputText)

Asynchronously generates the public key of an Ed25519 private key, also 32 bytes. A key of another length is an `IsoCryptoInputError`, here and in the functions below.

### signEd25519(params: { data: InputText; privateKey: InputText })

Asynchronously signs `data`, and returns a signature of 64 bytes, which any Ed25519 library can verify.

### verifyEd25519(params: { data: InputText; publicKey: InputText; signature: InputText })

Asynchronously checks that `signature` is of `data`, by the private key of `publicKey`, and resolves `true` or `false`.

It resolves `false` for a signature of the wrong length, and for any signature when the public key isn't a point on the curve, or when the key or the signature's first half is a point of small order or isn't encoded as RFC 8032 requires. Platforms disagree on those last two, which no real signer makes but which can match data nobody signed.

A signature given as text that isn't valid in its encoding throws an `IsoCryptoInputError`, as with `verifyHmac`.

## Types

Each is exported as a type, e.g. `import type { InputText } from 'iso-crypto'`.

### InputText

Type used to represent allowed text/data input.

`string | Uint8Array<ArrayBuffer> | { text: string; encoding: 'hex' | 'base64' | 'base64url' | 'utf8' } | { text: Uint8Array<ArrayBuffer>; encoding: 'raw' }`.

Text can also have the encoding `unsafe-lossy-utf8`, `unsafe-loose-base64` or `unsafe-loose-hex` (see [Upgrading to 5.0](#upgrading-to-50)). `InputEncoding` is every encoding text can have, and `OutputEncoding` every one `encode` writes. `Encoding` is the four that aren't unsafe.

`Uint8ArrayBuffer` is the `Uint8Array<ArrayBuffer>` member.

To verify the "buffer" input, pass the text to `decode` (which is done internally).

A plain string is inferred to be `UTF8` encoded.

### Hash

Type used to represent a specific hash algorithm.

`{ algorithm: 'SHA1'; size?: 160 } | { algorithm: 'SHA2'; size: 256 | 384 | 512 } | 'raw'`.

To avoid hashing (as it is sometimes used internally by algorithms) provide the `'raw'` option to return the input unchanged. `HashAlgorithm` is the same type without `'raw'`.

Generally defaults to `{ algorithm: 'SHA2', size: 256 }`.

### Encryption

Type used to represent a specific symmetric encryption algorithm.

`{ cipher: 'AES'; size: 128 | 192 | 256; mode: 'CBC' | 'CTR' } | { cipher: 'AES'; size: 128 | 256; mode: 'GCM' }`.

A `size` of 192 is deprecated, see [Symmetric Encryption](#symmetric-encryption).

Defaults to `{ cipher: 'AES', size: 256, mode: 'GCM' }`. `unsafeLegacyEncryption` is the default before iso-crypto 3, `{ cipher: 'AES', size: 256, mode: 'CTR' }`.

### Curve

Type used to represent a specific ECC curve. `'p256' | 'p384' | 'p521'` (`prime256v1`, `secp384r1`, `secp521r1`).

Generally defaults to `p256`.
