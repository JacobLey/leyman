# iso-crypto

## 5.0.0

### Major Changes

- 81558ba: `encrypt`, `decrypt` and `deriveKey` refuse an empty `secret` with an `IsoCryptoInputError`, as `hmac` always did. Code such as `secret: process.env.KEY ?? ''` used to encrypt with a key that anyone can compute wherever `KEY` wasn't set, and nothing said so.
  
  You are affected if a secret is empty somewhere, which may be only in one environment. What was encrypted there can be read by anyone. The new option `unsafeEmptySecret: true`, on all three, accepts an empty secret as before, so you can read that data and encrypt it again with a real one.
- 066df8c: AES-CBC and AES-CTR need a key that fits, as AES-GCM always did. With `hash: 'raw'`, `encrypt` took a secret of any size: a key of 1 byte was filled up with zeros, which makes it easy to guess, and the first bytes of a key that was too long were dropped. A SHA1 hash was filled up for AES-192 and AES-256 too. `encrypt` and `decrypt` now throw an `IsoCryptoInputError` for each.
  
  You are affected if you pass CBC or CTR as the `encryption`, together with `hash: 'raw'` and a secret that isn't exactly the key's size, or with SHA1. The default encryption is GCM, and the default hash fits every key.
  
  The new option `unsafeFitKey: true` fits the key as before, to read data that was encrypted with one. GCM refuses it. `eccEncrypt` and `eccDecrypt` work as they did, without an option.
- 18d3e78: Hex of odd length is refused with an `IsoCryptoInputError`. It was read with a `0` in front, so `abc` and `0abc` were the same bytes, and text that had lost a character gave other bytes instead of an error. Upper and lower case are both accepted as before.
  
  You are affected if you read hex that was cut short, or that `number.toString(16)` wrote, which leaves out leading zeros. That may be only some of your data. `encode` always writes two characters per byte.
  
  The new encoding `'unsafe-loose-hex'` reads such text as before. It is only for input, so `encode` and `encodeObject` refuse it.
- dbfa716: `compressEccPublicKey` and `decompressEccPublicKey` throw an `IsoCryptoInputError` for an uncompressed key that isn't a point on the curve. A compressed key keeps only one bit of y, so a key with a damaged y used to compress to a valid key of someone else's.
  
  You are affected only if you compress or decompress uncompressed keys that aren't valid. `eccEncrypt`, `eccDecrypt` and `seal` never accepted them, so there is no option to allow one. The check takes 2 to 4 microseconds, by the curve.
- 5cfb4c6: On Node.js, every function returns a plain `Uint8Array`, as in the browser. Many outputs were a `Buffer`, though the types said `Uint8Array`: those of `hash`, `hmac`, `randomBytes`, `generateEccPrivateKey`, `generateEccPublicKey`, `generateEd25519PrivateKey` and `signEd25519`, the `iv` of `encrypt` and `eccEncrypt`, and the `publicKey` of `eccEncrypt`.
  
  **Look for `toString('hex')` on a result before you upgrade.** It doesn't throw. It now gives `1,2,3` in place of `010203`, and `toString('base64')` the same, which your code may go on to store or compare. Use `encode(result, 'hex')`. TypeScript reports these calls, as the types never had `Buffer`'s methods, so JavaScript, and code with a cast or `any`, is where to look. These change without an error as well: `String(result)` and template literals, `JSON.stringify(result)`, and `result.slice()`, which copies where a `Buffer`'s is a view of the same memory.
  
  Every output is also on memory of its own. `decode` of bytes, `hash` with `'raw'`, and `compressEccPublicKey` or `decompressEccPublicKey` of a key already in that form used to return the memory they were given, so writing to one changed the other. If you wiped a key by wiping such a result, wipe both now.
  
  To keep the `Buffer`s while you migrate, import from the new `iso-crypto/unsafe-buffer-outputs`. It returns one for each output that was one in iso-crypto 4, and is the same as `iso-crypto` in the browser. Every key of `generateEccPrivateKey` is one there, also those that start with a zero byte, which weren't in iso-crypto 4. For one result, `Buffer.from(result.buffer)` makes one on the same memory. `iso-crypto/unsafe-legacy-errors` returns plain `Uint8Array`s too.
- ba44d4c: What another party sent is never an `IsoCryptoInputError`. A mistake in your own code is one, and a message or signature that is wrong in any way is a failed decryption or `false`:
  
  - `verifyHmac` and `verifyEd25519` resolve `false` for a signature whose text isn't valid in its encoding, such as hex with other characters. They used to throw, so checking a webhook took a `catch` as well.
  - `decrypt`, `eccDecrypt` and `open` reject with an `IsoCryptoDecryptionError` for `encrypted`, `iv` or `sealed` whose text isn't valid in its encoding, and for an `iv` of the wrong size.
  
  You are affected if you catch those errors, as to answer 400 for a malformed signature. Nothing throws there now, so call `decode` on the text first, which does. Input of the wrong type, an unknown encoding, and problems with your own secret, key or options are an `IsoCryptoInputError` as before. `iso-crypto/unsafe-legacy-errors` still throws iso-crypto 3's errors for what iso-crypto 3 refused.
- 25af152: `deriveKey` with PBKDF2 needs `iterations`, in the types and at run time. PBKDF2 is still the default algorithm, so `deriveKey({ secret, salt })` without options rejects with an `IsoCryptoInputError` too. HKDF is unaffected.
  
  You need the same number to derive the same key again, so it belongs beside the salt in what you store. A default hid that, and could never be raised without changing everyone's keys.
  
  You are affected if you derive a key with PBKDF2 and don't pass `iterations`. Pass `600_000` for the same keys as before, whatever the `hash`.
- c45170c: Base64 has to be padded right, or not at all, and have no bits set beyond its last whole byte. Both used to be ignored, so `q8E=`, `q8E` and `q8F===` were all the same two bytes. That is a problem where the text itself is compared or stored, such as a token. Now `q8E=` and `q8E` are accepted, and `q8F===` throws an `IsoCryptoInputError`. Whitespace, and either alphabet as `base64` or `base64url`, are accepted as before.
  
  Everything `encode` wrote, in any version, is still accepted. You are affected if you read base64 from another system that pads it wrongly, or text that was cut short or edited by hand. It may be only some of it, so tests can miss this. Every function that takes text refuses it, whether it is data, a key or a signature (which then doesn't match).
  
  The new encoding `'unsafe-loose-base64'` reads it as the same bytes as before. It is only for input, so `encode` and `encodeObject` refuse it. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for what is now refused.
- 4183da9: Text and bytes have to be valid UTF-8. Text with a lone surrogate (half of an emoji, left behind when a string is cut in the middle of one) was read with U+FFFD (`�`) in place of that half, so two passwords that differed only there gave the same key. `encode(bytes)` wrote U+FFFD in the same way for bytes that aren't UTF-8. Both now throw an `IsoCryptoInputError`.
  
  You are affected if you:
  
  - cut text by its length before you pass it in. `hash(title.slice(0, 100))` throws for a title with an emoji in just that place, and works for every other, so your tests may not have a case of it. Cut by code point (`[...title].slice(0, 100).join('')`) to keep the emoji whole, or call `toWellFormed()` on the text for the same bytes as before.
  - have a password, or any other stored text, that was cut like that.
  - call `encode` without an encoding on a hash, a key or encrypted data. The text it gave couldn't be turned back into the bytes, so use `'hex'` or `'base64'`.
  - call `encode` on what CBC or CTR decrypted with the wrong key, as when printing it.
  
  The new encoding `'unsafe-lossy-utf8'` does what `'utf8'` did, for every input and for the output of `encode`, so what was encrypted with such a password still decrypts. The new types `InputEncoding` and `OutputEncoding` are the encodings an input can have, and those `encode` writes. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for what is now refused.
- 5774701: `deriveKey` refuses `info` with PBKDF2, and `iterations` with HKDF, with an `IsoCryptoInputError`. It ignored them, so with PBKDF2 `info: 'a'` and `info: 'b'` gave the same key, where you'd expect two. The types refuse them too. `undefined` still means that the option is left out.
  
  You are affected if you pass one of them with the other algorithm. PBKDF2 is the default, so that includes `info` without an `algorithm`. Leave the option out, and `deriveKey` returns the same key as before.
- 5663c1e: `randomBytes` refuses a `size` that isn't a whole number with an `IsoCryptoInputError`. It used to round it down, so `randomBytes(4.5)` gave 4 bytes, and a mistake in a calculation went unnoticed.
  
  You are affected if you compute the size, as in `randomBytes(length / 2)`. To round down as before, pass `Math.floor(length / 2)`.

## 4.1.0

### Minor Changes

- 27e5ce7: `seal` encrypts a message with nothing but the receiver's public key, and `open` decrypts it with their private key:
  
  ```ts
  const sealed = await seal({ data, publicKey: bobPublic }, { info: 'chat v1' });
  const data = await open({ sealed, privateKey: bob }, { info: 'chat v1' });
  ```
  
  It is HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)) with P-256 and AES-256-GCM, so other languages can open and seal the same messages, and the README gives the exact format. Each message has a key of its own, where `eccEncrypt` uses one key for every message between two parties, in both directions. Use `seal` for anything new. It doesn't say who sent the message, as anyone with the public key can seal one.
- 37b3227: `signEd25519` signs data with a private key, and `verifyEd25519` checks the signature with the public key:
  
  ```ts
  const privateKey = await generateEd25519PrivateKey();
  const publicKey = await generateEd25519PublicKey(privateKey);
  
  const signature = await signEd25519({ data, privateKey });
  const isValid = await verifyEd25519({ data, publicKey, signature });
  ```
  
  It uses the Ed25519 of Node.js and of the browser (Chrome and Edge 137, Firefox 129, Safari 17 or later). Those accept different signatures where the key or the signature is malformed on purpose, so `verifyEd25519` refuses these itself and answers the same on each. The same data can have a different signature each time, so don't use one as an ID.

### Patch Changes

- 6cd5d85: Every asynchronous function uses the bytes it was called with, on Node.js and in every browser, whatever happens to them afterwards. `encrypt`, `decrypt`, `eccEncrypt` and `eccDecrypt`, and in the browser `hmac`, `verifyHmac` and `deriveKey` too, read some of their inputs after they had already returned a promise. So wiping a raw key right after the call (`key.fill(0)`) could encrypt with a key of zeros, without an error, and reusing the data's buffer encrypted its new contents. They now read every input before returning, and copy the bytes they use later.
  
  Data encrypted while its key was being wiped decrypts with a key of zeros, not with the original key.
- adfc91e: Hex text of any length decodes. Text over about 5.6 million characters threw a `RangeError` for overflowing the stack. Encoding and decoding large hex is also about ten times faster, and uses about a tenth of the memory.
- 7943c02: In a browser page that isn't a secure context, which has no `crypto.subtle`, functions that need it reject with an `IsoCryptoInputError` that says so. They rejected with a `TypeError` about `undefined`, or claimed that the platform doesn't support AES-256-GCM.
- 44d20f7: - `encode` to `utf8` keeps a leading byte order mark. It was dropped, so text starting with one didn't come back from `decrypt` as it was encrypted.
  - `decode` ignores ASCII whitespace in base64 and base64url wherever it is. Whether text with some was accepted used to depend on its length.
  - `decodeObject` and `encodeObject` keep a `__proto__` key as a property, where it set the result's prototype.

## 4.0.2

### Patch Changes

- 61c799d: `deriveKey` throws an `IsoCryptoInputError` for any option of `null`, on Node.js and in every browser, whatever the algorithm, like any other option outside its type. It used to take a `hash` or `info` of `null` as the default, SHA256 and no info, where every other option is defaulted only when it is `undefined` or left out, as these still are. An option the algorithm doesn't use, `iterations` under HKDF or `info` under PBKDF2, is now checked against its type too, where it used to be ignored whatever its value, so a mistake in it no longer goes unnoticed. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for a `hash` or `info` outside its type, and a `RangeError` for a `size` or `iterations` outside it, as for any other such value.
- 54b2ed0: Bytes backed by a detached `ArrayBuffer`, one whose memory was transferred away (by `postMessage`, `structuredClone` or `ArrayBuffer.prototype.transfer`), throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. `node:crypto` and Web Crypto read them as empty, so `hash` returned the hash of no bytes, while `encode` threw the engine's own `TypeError`. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.
- 1d7d349: A public key in hybrid form (ANSI X9.62's uncompressed key with the prefix `06` or `07`) throws an `IsoCryptoInputError` (or rejects with one, from a function that returns a promise) from `eccEncrypt`, `eccDecrypt`, `compressEccPublicKey` and `decompressEccPublicKey`, with the same message on Node.js and in every browser, even when the key, or a subclass it is an instance of, defines a `byteLength` of its own. SEC 1 doesn't define the form, and it behaved differently on each platform: Node.js took it as the uncompressed key, even with the wrong parity in its prefix, Chromium and Firefox refused it with an `IsoCryptoInputError` caused by their `DataError`, and WebKit imported it, skipping the browser build's check that the key is a point on the curve, then rejected with its own `OperationError` rather than an `IsoCryptoError`. `compressEccPublicKey` compressed it, ignoring its prefix, and `decompressEccPublicKey` returned it unchanged. Replace the prefix with `04` to pass such a key uncompressed. `iso-crypto/unsafe-legacy-errors` throws an `Error`.
- b9e692c: Params or options that aren't an object, such as `null`, a string or an array (of any realm), throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) naming the function and parameter, e.g. `encrypt's options must be an object or undefined`, with the same message on Node.js and in every browser. `null` used to throw JavaScript's own `TypeError`, worded differently by each engine, a primitive was read as having no properties, and an array as having properties named by index, so `decodeObject(['aa'], 'hex')` returned `{ 0: … }`. This covers `params` and `options` of `encrypt`, `decrypt`, `eccEncrypt`, `eccDecrypt`, `hmac`, `verifyHmac` and `deriveKey`, and `obj` of `decodeObject` and `encodeObject`. Options of `undefined` are still no options. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any option outside its type.
- f68c9ca: A `Uint8Array` from another realm, such as an iframe or a `node:vm` context, is accepted as `InputText` on Node.js and in every browser, and read like one of the caller's own. It used to throw an `IsoCryptoInputError` saying the input wasn't text, because the check used `instanceof Uint8Array`, which only matches the realm iso-crypto runs in. Other typed arrays, such as a `Uint8ClampedArray`, and objects that only name themselves a `Uint8Array`, are still refused.
- 54b2ed0: A `Uint8Array` passed as `InputText` is read by its internal slots, as Node.js and Web Crypto read it, and not by properties the caller can redefine on it or on a subclass, such as `byteLength`. A public key with a `byteLength` of its own used to skip the browser build's check that an uncompressed key is a point on the curve, which guards against an invalid curve attack, and Web Crypto then used the key's real bytes. Functions that return bytes they were given, such as `decode`, `hash` with `raw` and `compressEccPublicKey` of a key already compressed, return a new `Uint8Array` on the same memory, rather than the object passed in.
- 2e95653: `compressEccPublicKey` and `decompressEccPublicKey` throw an `IsoCryptoInputError` for a public key that isn't a compressed or uncompressed key for the curve (an even or odd prefix and the curve's coordinate length, or the prefix `04` and twice that), with the same message `eccEncrypt` and `eccDecrypt` give for one, on Node.js and in every browser. They only checked a compressed key's prefix: `compressEccPublicKey` compressed any longer input, such as 70 zero bytes or an uncompressed key with any prefix, and returned any shorter input as it was, and `decompressEccPublicKey` returned any longer input as it was. `eccEncrypt` and `eccDecrypt` check the form before Node.js or Web Crypto sees the key, so they throw the same error with no `cause` on both builds, where Node.js and the browser build gave the platform's error as the cause for some such keys. `iso-crypto/unsafe-legacy-errors` throws an `Error`, as iso-crypto 3 did for the keys it refused itself.
- 72bbf99: Each property of an `InputText` object (`text` and `encoding`), a hash, an encryption and `deriveKey`'s options is read once, then checked, and only the value checked is used, on Node.js and in every browser. A getter that gave the check one value and the call another could make `decode` return a string typed as bytes, hash with a size other than the one checked, or encrypt with an unchecked mode, which threw whatever `node:crypto` or Web Crypto threw, and could make the browser build's `deriveKey` call Web Crypto with an algorithm other than PBKDF2 or HKDF.
- 08671fe: Bytes backed by a resizable `ArrayBuffer` (one made with `maxByteLength`) throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. Web Crypto refused them with its own `TypeError`, as its buffer sources don't allow resizable buffers, while `node:crypto` used them, and functions that don't call Web Crypto, like `encode`, used them in both. The check works for a buffer from another realm, and for a view of fixed length on a resizable buffer. Copy the bytes to a new `Uint8Array` to pass them in. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.
- d20792a: Bytes backed by a `SharedArrayBuffer`, which `Uint8Array<ArrayBuffer>` already excludes, throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. Web Crypto refused them with its own `TypeError` while `node:crypto` used them, and functions that don't call Web Crypto, like `encode`, used them in both. The check reads the bytes' internal slots, as Node.js and Web Crypto do, rather than properties the caller can redefine, so it catches a `SharedArrayBuffer` from another realm, one that names itself an `ArrayBuffer` with `Symbol.toStringTag`, and bytes with a `buffer` property or getter of their own, and it accepts an `ArrayBuffer` that names itself a `SharedArrayBuffer`. It works on pages that don't define the global `SharedArrayBuffer`. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.

## 4.0.1

### Patch Changes

- f035ede: `IsoCryptoInputError`'s documentation lists an option outside its type and input that isn't `InputText` among its causes, as iso-crypto 4 checks both.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- 1c889bc: Every option is checked against its type when called, so a value outside it, such as an unknown hash name from untyped JavaScript or a cast, throws an `IsoCryptoInputError` (or rejects with one, from a function that returns a promise) with the same message on Node.js and in every browser. It used to throw whatever `node:crypto` or Web Crypto threw, which differed, or was taken for another value: `encode` with an unknown encoding returned base64url, `decode` read text with an unknown encoding as base64, and `deriveKey` on Node.js ran PBKDF2 for an unknown algorithm. The options checked are hashes (including `size`, and `raw` only where hashing can be skipped), encryptions (including AES-GCM's 128 or 256 bits), curves, encodings, `deriveKey`'s `algorithm`, `InputText` itself, and `randomBytes`' size and `deriveKey`'s `size` and `iterations`, which must be numbers. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for an option outside its type, as iso-crypto 3 didn't check them.

## 4.0.0

### Major Changes

- 85f347f: Every failure throws iso-crypto's own `IsoCryptoInputError` or `IsoCryptoDecryptionError`, both extending `IsoCryptoError`, with the same class and message on Node.js and in every browser. It used to throw whatever `node:crypto` or Web Crypto threw, which is now the `cause`. Encrypted data is unaffected.
  
  To migrate, check for the new classes, or import from `iso-crypto/unsafe-legacy-errors` to keep iso-crypto 3's errors for now. See the README's [Upgrading to 4.0](https://github.com/JacobLey/leyman/tree/main/tools/iso-crypto#upgrading-to-40) section.
  
  | Failure | iso-crypto 3 | iso-crypto 4 |
  | --- | --- | --- |
  | Invalid hex, additional data outside GCM | `TypeError` | `IsoCryptoInputError` |
  | Invalid base64 | `DOMException` `InvalidCharacterError` | `IsoCryptoInputError` |
  | Key size, iterations, HKDF size or `randomBytes` size out of range | `RangeError` | `IsoCryptoInputError` |
  | A hash shorter than a GCM key | `RangeError` | `IsoCryptoInputError` |
  | An IV of the wrong size | Node.js `TypeError`, Web Crypto `OperationError` | `IsoCryptoInputError` |
  | AES-192 in Chromium | Chromium's `DOMException` | `IsoCryptoInputError` |
  | Raw key of the wrong size, empty HMAC secret, private key out of range | `RangeError` | `IsoCryptoInputError` |
  | Public key off the curve | `Error`, Node.js `Error`, or Web Crypto `DataError` | `IsoCryptoInputError` |
  | GCM content that fails authentication | Node.js `Error` ("Unsupported state or unable to authenticate data"), Web Crypto `OperationError` | `IsoCryptoDecryptionError` |
  | GCM content shorter than its tag | `DOMException` `OperationError` | `IsoCryptoDecryptionError` |
  | CBC content that isn't whole blocks, or has invalid padding | Node.js `Error` (`ERR_OSSL_*`), Web Crypto `OperationError` | `IsoCryptoDecryptionError` |

## 3.2.1

### Patch Changes

- 4de8746: - `Uint8ArrayBuffer`, the bytes every function takes and returns, is now `Uint8Array<ArrayBuffer>`, so outputs, sliced or not, pass back in as inputs: `encode(hashed.subarray(0, 4))` type-checks.
  - `decodeObject` and `encodeObject` accept an object typed by an `interface`, and keep its optional properties optional.
  - In the browser, `eccEncrypt` and `eccDecrypt` check that an uncompressed public key is on the curve, and refuse one that isn't with a `DataError`, as Node.js does.
  - In the browser, `eccEncrypt` and `eccDecrypt` accept a private key without its leading zero bytes (or with extra ones), as on Node.js.
  - In the browser, `generateEccPublicKey`, `eccEncrypt` and `eccDecrypt` throw a `RangeError` for a private key outside the curve's range, as on Node.js.
  - `deriveKey` throws a `RangeError` on both builds for a `size` that isn't a positive multiple of 8 or exceeds 255 HKDF hash blocks, and for `iterations` that aren't an integer from 1 to 2,147,483,647.
  - `randomBytes` rejects with the same `RangeError` on both builds for a `size` below 0, above 2,147,483,647 or `NaN`.

## 3.2.0

### Minor Changes

- 16e1f60: Add `hmac` and `verifyHmac`, for signing data with a shared secret and checking a signature in constant time, on both Node.js and the browser. Built on SHA1, SHA256 (default), SHA384 or SHA512. A signature of the wrong length makes `verifyHmac` resolve `false`, so it can check a webhook signature, such as Standard Webhooks' `v1` HMAC-SHA256 of `id.timestamp.body`, without extra length checks.

## 3.1.5

### Patch Changes

- 72a0ab2: In Node.js, GCM `decrypt` only accepts the full 16 byte authentication tag. Node 22 and 24 accepted a truncated 4, 8 or 12 byte tag, so encrypted content shorter than 16 bytes could authenticate as empty data. Such content now rejects with an `OperationError` `DOMException`, as it does in the browser.

## 3.1.4

### Patch Changes

- a10759a: `decode` converts base64 and base64url text to bytes about 10 times faster on large inputs.

## 3.1.3

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 3.1.2

### Patch Changes

- f9ea648: The browser implementation derives ECC public keys about 10× faster (P-521: from about 63 ms to 5.5 ms, on every `eccEncrypt`, `eccDecrypt` and `generateEccPublicKey`), with a Montgomery ladder in Jacobian coordinates that needs one modular inverse instead of one per point operation. Its steps no longer follow the private key's bits, as double-and-add's did, which narrows a timing side channel; BigInt arithmetic isn't constant-time, so it doesn't close it.

## 3.1.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 3.1.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 3.0.2

### Patch Changes

- 6798aca: Document the exported and unexported types accurately (`InputText`, `Hash`, `Curve`), the `as const` and `Uint8Array<ArrayBuffer>` type traps, and the Node.js requirement. Fix the swapped `privateKey` and `publicKey` descriptions on `eccDecrypt`.
- 4a1b259: `InputText`, `HashAlgorithm` and `Uint8ArrayBuffer` are exported as types.
- 9be943b: Type `size` options as the number literals they accept (e.g. `256`), like `cipher` and `mode` already accept their string literals. The `Sizes` enum still works.

## 3.0.1

### Patch Changes

- b796ff7: `decompressEccPublicKey` (and so `eccEncrypt`/`eccDecrypt` in the browser) throws "Public key is not a point on the curve" for a compressed public key whose x coordinate has no point on the curve. It used to loop forever, so an untrusted public key could hang the page. Compressed keys with the wrong length or prefix are rejected too.

## 3.0.0

### Major Changes

- 3cfb04d: The default encryption for `encrypt`, `decrypt`, `eccEncrypt` and `eccDecrypt` is AES-256-GCM, which detects tampering, instead of AES-256-CTR. Data encrypted with the old default no longer decrypts with the default (it rejects rather than returning garbage). Pass the new `unsafeLegacyEncryption` export, the old default, as the `encryption` option to read it. Data encrypted with an explicit `encryption` option is unaffected.
  
  ```ts
  import { decrypt, unsafeLegacyEncryption } from 'iso-crypto';
  
  await decrypt({ encrypted, iv, secret }, { encryption: unsafeLegacyEncryption });
  ```
- 0223af7: `decode` throws a `TypeError` for hex text with characters other than `0-9` and `a-f`, which were silently decoded as `0`. Valid hex, in either case and of odd length, decodes as before.

### Minor Changes

- b212ca0: Add an `additionalData` option to `encrypt`, `decrypt`, `eccEncrypt` and `eccDecrypt` for AES-GCM: data that is authenticated but not encrypted, so decryption rejects unless given the same value (e.g. binding a ciphertext to a record ID). Other modes throw a `TypeError` rather than ignore it.

## 2.1.0

### Minor Changes

- 788f0e0: Add AES-GCM (`{ mode: 'GCM' }`), which detects tampering: `decrypt` rejects altered content or the wrong secret. Node.js and browser output interoperate, with the authentication tag appended to the encrypted content as Web Crypto does. GCM never pads a short key with zeros, as CBC and CTR do: a `'raw'` secret must be exactly the key size, and a hash at least that long, or `encrypt` and `decrypt` throw a `RangeError`. `eccEncrypt` and `eccDecrypt` with GCM derive the AES key from the ECDH shared secret with HKDF-SHA256, rather than using the shared secret directly as CBC and CTR do.
  
  Add `deriveKey`, for PBKDF2 (passwords, 600,000 iterations by default) and HKDF (high-entropy secrets) key derivation.

### Patch Changes

- af3e088: Browser AES-128 and AES-192 CTR now increment the full 128 bit counter block, matching Node.js. Previously only the low 64 or 96 bits incremented, so in the rare case those bits overflowed mid-message the output differed from (and could not be decrypted by) Node.js.
- 63f769f: Deprecate 192-bit AES keys (`Sizes.KEY_192`), which Chromium-based browsers do not support. They still work for CBC and CTR on Node.js, Firefox and Safari, so existing data stays readable. AES-GCM only accepts 128 or 256 bit keys.
- c8a2cd0: `encode` to base64 or base64url no longer overflows the stack on large inputs.
- 4b095b8: Browser `randomBytes` supports sizes above 65,536 bytes, matching Node.js.
- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- ac478a2: Make the package easier to find and evaluate: a clearer npm description and keywords, and a README that opens with highlights and how it compares to alternatives.

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 9b882be: Export `Ciphers`, `Modes`, `Sizes` and `Algorithms` as regular enums. As `const enum`s, the published declarations could not be used by consumers compiling with `isolatedModules` (e.g. swc, esbuild, Vite). The emitted JavaScript is unchanged.

## 1.2.4

### Patch Changes

- 9694f33: Bump dependencies

## 1.2.3

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 1.2.2

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 1.2.1

### Patch Changes

- e718f38: Update dependencies

## 1.2.0

### Minor Changes

- 24d8e87: Enforce no-magic numbers/strings

### Patch Changes

- 1bd9dc0: Add barrelify to iso-crypto
- bcd9e61: Bump dependencies

## 1.1.3

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- ff72123: Bump typescript eslint, apply/ignore rules

## 1.1.2

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 1.1.1

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
