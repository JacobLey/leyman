---
"iso-crypto": minor
---

`seal` encrypts a message with nothing but the receiver's public key, and `open` decrypts it with their private key:

```ts
const sealed = await seal({ data, publicKey: bobPublic }, { info: 'chat v1' });
const data = await open({ sealed, privateKey: bob }, { info: 'chat v1' });
```

It is HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)) with P-256 and AES-256-GCM, so other languages can open and seal the same messages, and the README gives the exact format. Each message has a key of its own, where `eccEncrypt` uses one key for every message between two parties, in both directions. Use `seal` for anything new. It doesn't say who sent the message, as anyone with the public key can seal one.
