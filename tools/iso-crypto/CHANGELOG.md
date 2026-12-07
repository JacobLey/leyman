# iso-crypto

## 4.0.1

### Patch Changes

- f035ede: `IsoCryptoInputError`'s documentation lists an option outside its type and input that isn't `InputText` among its causes, as iso-crypto 4 checks both.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- 1c889bc: Every option is checked against its type when called, so a value outside it, such as an unknown hash name from untyped JavaScript or a cast, throws an `IsoCryptoInputError` (or rejects with one, from a function that returns a promise) with the same message on Node.js and in every browser. It used to throw whatever `node:crypto` or Web Crypto threw, which differed, or was taken for another value: `encode` with an unknown encoding returned base64url, `decode` read text with an unknown encoding as base64, and `deriveKey` on Node.js ran PBKDF2 for an unknown algorithm. The options checked are hashes (including `size`, and `raw` only where hashing can be skipped), encryptions (including AES-GCM's 128 or 256 bits), curves, encodings, `deriveKey`'s `algorithm`, `InputText` itself, and `randomBytes`' size and `deriveKey`'s `size` and `iterations`, which must be numbers. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for an option outside its type, as iso-crypto 3 didn't check them.

## 4.0.0

### Major Changes

- 85f347f: Every failure throws iso-crypto's own `IsoCryptoInputError` or `IsoCryptoDecryptionError`, both extending `IsoCryptoError`, with the same class and message on Node.js and in every browser. It used to throw whatever `node:crypto` or Web Crypto threw, which is now the `cause`. Encrypted data is unaffected.
  
  To migrate, check for the new classes, or import from `iso-crypto/unsafe-legacy-errors` to keep iso-crypto 3's errors for now. See the README's [Upgrading to 4.0](https://github.com/JacobLey/leyman/tree/main/tools/iso-crypto#upgrading-to-40) section.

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
