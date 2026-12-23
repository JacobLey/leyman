---
"iso-crypto": major
---

On Node.js, every function returns a plain `Uint8Array`, as in the browser. Many outputs were a `Buffer`, though the types said `Uint8Array`: those of `hash`, `hmac`, `randomBytes`, `generateEccPrivateKey`, `generateEccPublicKey`, `generateEd25519PrivateKey` and `signEd25519`, the `iv` of `encrypt` and `eccEncrypt`, and the `publicKey` of `eccEncrypt`.

**Look for `toString('hex')` on a result before you upgrade.** It doesn't throw. It now gives `1,2,3` in place of `010203`, and `toString('base64')` the same, which your code may go on to store or compare. Use `encode(result, 'hex')`. TypeScript reports these calls, as the types never had `Buffer`'s methods, so JavaScript, and code with a cast or `any`, is where to look. These change without an error as well: `String(result)` and template literals, `JSON.stringify(result)`, and `result.slice()`, which copies where a `Buffer`'s is a view of the same memory.

Every output is also on memory of its own. `decode` of bytes, `hash` with `'raw'`, and `compressEccPublicKey` or `decompressEccPublicKey` of a key already in that form used to return the memory they were given, so writing to one changed the other. If you wiped a key by wiping such a result, wipe both now.

To keep the `Buffer`s while you migrate, import from the new `iso-crypto/unsafe-buffer-outputs`. It returns one for each output that was one in iso-crypto 4, and is the same as `iso-crypto` in the browser. Every key of `generateEccPrivateKey` is one there, also those that start with a zero byte, which weren't in iso-crypto 4. For one result, `Buffer.from(result.buffer)` makes one on the same memory. `iso-crypto/unsafe-legacy-errors` returns plain `Uint8Array`s too.
