# Upgrading iso-crypto

## 5.0

Everything iso-crypto 4 encrypted, hashed, signed or encoded can still be read. The changes that are easiest to miss come first, here and in the sections below:

| What changed                                            | Who notices                                                            | The way back                                   |
| ------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------- |
| Outputs are plain `Uint8Array`s                         | On Node.js, `result.toString('hex')`, which gives `1,2,3`              | Import from `iso-crypto/unsafe-buffer-outputs` |
| A wrong message or signature isn't an input error       | A `catch` around `verifyHmac` or `decrypt` that answers bad input      | Call `decode` first, which throws              |
| Text and bytes have to be valid UTF-8                   | Text cut inside an emoji, and `encode` of a hash without an encoding   | The encoding `unsafe-lossy-utf8`               |
| Base64 has to be padded right, or not at all            | Base64 from another system that pads it wrongly, or that was cut short | The encoding `unsafe-loose-base64`             |
| Hex needs an even number of characters                  | Hex that was cut short, and `number.toString(16)`                      | The encoding `unsafe-loose-hex`                |
| An uncompressed public key has to be on the curve       | `compressEccPublicKey` of a damaged or made-up key                     | None: such a key never worked                  |
| An empty secret is refused                              | `secret: process.env.KEY ?? ''` where `KEY` isn't set                  | The option `unsafeEmptySecret: true`           |
| CBC and CTR need a key that fits                        | CBC or CTR with a `raw` key of another size, or with SHA1              | The option `unsafeFitKey: true`                |
| `randomBytes` needs a whole number                      | `randomBytes(length / 2)` where `length` is odd                        | `Math.floor`                                   |
| `deriveKey` refuses an option its algorithm doesn't use | `info` with PBKDF2, or `iterations` with HKDF                          | Leave the option out: the key is the same      |
| `deriveKey` with PBKDF2 needs `iterations`              | Every call without it, and TypeScript reports each                     | `iterations: 600_000`, the old default         |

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

It returns a `Buffer` on Node.js for each output that was one in iso-crypto 4, and is the same as `iso-crypto` in the browser. A key of `generateEccPrivateKey` is always a `Buffer` from there, where iso-crypto 4 left out those that start with a zero byte, about 1 in 256. That is why it is `unsafe`: code that relies on it only works on Node.js. For one result, `Buffer.from(result.buffer)` makes a `Buffer` on the same memory.

### A wrong message or signature isn't an input error

A signature that wasn't valid hex or base64 made `verifyHmac` and `verifyEd25519` throw, so a webhook sent by anyone could end as a server error unless you had a `catch` for it. `decrypt` threw the class meant for your own mistakes when someone else's message had a bad IV. Now there is one rule: **a mistake in your own code is an `IsoCryptoInputError`, and a message or signature that is wrong in any way is a failed decryption or `false`.**

- `verifyHmac` and `verifyEd25519` resolve `false` for a signature whose text isn't valid in its encoding. A `catch` that handled it no longer runs, and you can remove it.
- `decrypt`, `eccDecrypt` and `open` reject with an `IsoCryptoDecryptionError` for a message or IV whose text isn't valid in its encoding, and for an IV of the wrong size.

Input of the wrong type, an unknown encoding name, and anything wrong with your own secret, key or options are still an `IsoCryptoInputError`. To answer malformed text differently from a signature that doesn't match, decode it yourself:

```ts
import { decode, verifyHmac } from 'iso-crypto';

const check = async (data: string, secret: string, text: string) => {
    const signature = decode({ text, encoding: 'base64' }); // Throws an `IsoCryptoInputError` if it isn't base64
    return verifyHmac({ data, secret, signature });
};
```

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

Everything `encode` wrote, in any version, is still accepted. You are affected if you read base64 from another system that pads it wrongly, or text that was cut short or edited by hand, whether it is data or a key. As a signature, or as a message to decrypt, it is just [a wrong one](#a-wrong-message-or-signature-isnt-an-input-error).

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

### An uncompressed public key has to be on the curve

A compressed key holds only x, and whether y is odd or even. So `compressEccPublicKey` turned an uncompressed key with a wrong y, such as one with a damaged byte, into a valid key that belongs to someone else, or to no one. Both functions now throw an `IsoCryptoInputError` for an uncompressed key that isn't a point on the curve. `eccEncrypt` and `eccDecrypt` always refused such a key, and so did `seal`.

A key that `compressEccPublicKey` gets compressed already is returned as it is, without a check. To check one, decompress it.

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

### CBC and CTR need a key that fits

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

### `randomBytes` needs a whole number

`randomBytes(4.5)` used to round down and give 4 bytes. A fraction there is nearly always a mistake in a calculation, and rounding hid that the result is shorter than was asked for. It now rejects with an `IsoCryptoInputError`. To round down as before, write `randomBytes(Math.floor(size))`.

### `deriveKey` refuses an option its algorithm doesn't use

`info` is for HKDF, and PBKDF2 ignored it, so `info: 'a'` and `info: 'b'` gave the same key where you'd expect two. `iterations` is for PBKDF2, and HKDF ignored it, so a password was no harder to guess for it. Each now rejects with an `IsoCryptoInputError`, and TypeScript reports it too. `undefined` still counts as left out.

Leave the option out to get the key you had. For several keys from one password, derive one with PBKDF2, and pass that to `deriveKey` with `algorithm: 'HKDF'` and an `info` for each.

### `deriveKey` with PBKDF2 needs `iterations`

PBKDF2 is slow on purpose, and `iterations` says how slow. You need the same number to derive the same key again, so it is part of your data, but the default hid that. It also couldn't be raised: advice goes up over the years, and a new default would have locked everyone out of what they had encrypted. So PBKDF2, still the default algorithm, now rejects without `iterations`. HKDF doesn't use it.

`600_000` gives every key iso-crypto 4 derived without a number, whatever the `hash`:

<!-- twoslash
declare const password: string;
declare const salt: Uint8Array<ArrayBuffer>;
-->
```ts
import { deriveKey } from 'iso-crypto';

const key = await deriveKey({ secret: password, salt }, { iterations: 600_000 });
```

Store the number beside the salt from now on. Then you can [raise it for new keys](https://www.npmjs.com/package/iso-crypto#derivekeyparams--secret-inputtext-salt-inputtext--options-pbkdf2options--hkdfoptions), and still read the old ones.

## 4.0

### Errors are iso-crypto's own classes

[Errors](https://www.npmjs.com/package/iso-crypto#errors) used to be whatever Node.js or Web Crypto threw, which differed between the two, so code that checks an error's class or message needs updating. The platform's error, where there was one, is now the `cause`. The [changelog](https://github.com/JacobLey/leyman/blob/main/tools/iso-crypto/CHANGELOG.md#400) lists what each failure used to throw.

To keep iso-crypto 3's errors while you migrate, import from `iso-crypto/unsafe-legacy-errors` instead of `iso-crypto`. It has the same exports, and its functions throw iso-crypto 3's errors. Where its two builds differed, they throw what Node.js threw, so a `RangeError` for input iso-crypto 3 accepted in the browser. An option outside its type, which iso-crypto 3 didn't check, throws a `TypeError`. For what [iso-crypto 5 refuses](#50), they throw a `RangeError` for a key, secret or number, and a `TypeError` for the rest. Functions iso-crypto 3 didn't have (`seal`, `open` and those for Ed25519) throw an `IsoCryptoError` from there too. Its outputs are plain `Uint8Array`s:

```ts
import { decrypt, encrypt } from 'iso-crypto/unsafe-legacy-errors';
```

It changes only the modules that import it, not another package's use of iso-crypto. It is `unsafe` because those errors differ between Node.js and browsers, so code that relies on them behaves differently on each. It is meant for migrating, not for new code.

## 3.0

3.0 changed the default encryption. The [changelog](https://github.com/JacobLey/leyman/blob/main/tools/iso-crypto/CHANGELOG.md#300) has its notes.
