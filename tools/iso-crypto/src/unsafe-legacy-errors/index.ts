/**
 * The iso-crypto API, throwing the errors iso-crypto 3 threw instead of an `IsoCryptoError`: the platform's own error
 * (its `cause` now), or the `RangeError`, `TypeError` or `DOMException` iso-crypto threw itself. Those differ between
 * Node.js and the browser, which is why iso-crypto 4 replaced them.
 *
 * For code that handles iso-crypto 3's errors and isn't migrated yet: import from here instead of `iso-crypto`.
 * It changes nothing else, and only the code that imports from here.
 *
 * The functions iso-crypto 3 didn't have (`seal`, `open` and those for Ed25519) throw an `IsoCryptoError` here too, as
 * there is no error of iso-crypto 3's to throw.
 *
 * @module
 */
/* eslint-disable import-x/export -- Each function exported here replaces the one of the same name in `export *`, as
   a module's own exports take precedence: https://tc39.es/ecma262/#sec-getexportednames */
import * as IsoCrypto from '#internal/index.js';
import { unsafeLegacyErrors, unsafeLegacyVerifyHmac } from '#internal/iso/lib/legacy-errors.js';

export * from '#internal/index.js';

export const compressEccPublicKey: typeof IsoCrypto.compressEccPublicKey = unsafeLegacyErrors(
    IsoCrypto.compressEccPublicKey
);
export const decode: typeof IsoCrypto.decode = unsafeLegacyErrors(IsoCrypto.decode);
export const decodeObject: typeof IsoCrypto.decodeObject = unsafeLegacyErrors(
    IsoCrypto.decodeObject
);
export const decompressEccPublicKey: typeof IsoCrypto.decompressEccPublicKey = unsafeLegacyErrors(
    IsoCrypto.decompressEccPublicKey
);
export const decrypt: typeof IsoCrypto.decrypt = unsafeLegacyErrors(IsoCrypto.decrypt);
export const deriveKey: typeof IsoCrypto.deriveKey = unsafeLegacyErrors(IsoCrypto.deriveKey);
export const eccDecrypt: typeof IsoCrypto.eccDecrypt = unsafeLegacyErrors(IsoCrypto.eccDecrypt);
export const eccEncrypt: typeof IsoCrypto.eccEncrypt = unsafeLegacyErrors(IsoCrypto.eccEncrypt);
export const encode: typeof IsoCrypto.encode = unsafeLegacyErrors(IsoCrypto.encode);
export const encodeObject: typeof IsoCrypto.encodeObject = unsafeLegacyErrors(
    IsoCrypto.encodeObject
);
export const encrypt: typeof IsoCrypto.encrypt = unsafeLegacyErrors(IsoCrypto.encrypt);
export const generateEccPrivateKey: typeof IsoCrypto.generateEccPrivateKey = unsafeLegacyErrors(
    IsoCrypto.generateEccPrivateKey
);
export const generateEccPublicKey: typeof IsoCrypto.generateEccPublicKey = unsafeLegacyErrors(
    IsoCrypto.generateEccPublicKey
);
export const hash: typeof IsoCrypto.hash = unsafeLegacyErrors(IsoCrypto.hash);
export const hmac: typeof IsoCrypto.hmac = unsafeLegacyErrors(IsoCrypto.hmac);
export const randomBytes: typeof IsoCrypto.randomBytes = unsafeLegacyErrors(IsoCrypto.randomBytes);
export const verifyHmac: typeof IsoCrypto.verifyHmac = unsafeLegacyVerifyHmac(IsoCrypto.verifyHmac);
