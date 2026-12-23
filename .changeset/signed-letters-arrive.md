---
"iso-crypto": minor
---

`signEd25519` signs data with a private key, and `verifyEd25519` checks the signature with the public key:

```ts
const privateKey = await generateEd25519PrivateKey();
const publicKey = await generateEd25519PublicKey(privateKey);

const signature = await signEd25519({ data, privateKey });
const isValid = await verifyEd25519({ data, publicKey, signature });
```

It uses the Ed25519 of Node.js and of the browser (Chrome and Edge 137, Firefox 129, Safari 17 or later). Those accept different signatures where the key or the signature is malformed on purpose, so `verifyEd25519` refuses these itself and answers the same on each. The same data can have a different signature each time, so don't use one as an ID.
