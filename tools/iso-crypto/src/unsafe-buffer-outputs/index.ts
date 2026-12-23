/**
 * The iso-crypto API, with a `Buffer` on Node.js for each output that was one in iso-crypto 4, where `iso-crypto`
 * returns a plain `Uint8Array`. In the browser it is the same as `iso-crypto`.
 *
 * For code that calls `Buffer`'s methods on those outputs and isn't migrated yet, such as `toString('hex')`: import
 * from here instead of `iso-crypto`. It changes nothing else, and only the code that imports from here.
 *
 * The types don't say which outputs are a `Buffer`, as they didn't in iso-crypto 4. The others were always a plain
 * `Uint8Array`, and still are.
 *
 * @module
 */
/* eslint-disable import-x/export -- Each function exported here replaces the one of the same name in `export *`, as
   a module's own exports take precedence: https://tc39.es/ecma262/#sec-getexportednames */
import { toBufferOutput } from '#buffer-outputs';
import * as IsoCrypto from '#internal/index.js';

export * from '#internal/index.js';

export const eccEncrypt: typeof IsoCrypto.eccEncrypt = async (params, options) => {
    const { encrypted, iv, publicKey } = await IsoCrypto.eccEncrypt(params, options);
    return { encrypted, iv: toBufferOutput(iv), publicKey: toBufferOutput(publicKey) };
};
export const encrypt: typeof IsoCrypto.encrypt = async (params, options) => {
    const { encrypted, iv } = await IsoCrypto.encrypt(params, options);
    return { encrypted, iv: toBufferOutput(iv) };
};
/**
 * In iso-crypto 4, a key that starts with a zero byte was a plain `Uint8Array`: about half of p521's, and one in 256 of
 * the others.
 *
 * @param [curve] - curve algorithm, defaults to p256
 * @returns random private key
 */
export const generateEccPrivateKey: typeof IsoCrypto.generateEccPrivateKey = async curve => {
    const key = await IsoCrypto.generateEccPrivateKey(curve);
    return key[0] === 0 ? key : toBufferOutput(key);
};
export const generateEccPublicKey: typeof IsoCrypto.generateEccPublicKey = (privateKey, curve) =>
    toBufferOutput(IsoCrypto.generateEccPublicKey(privateKey, curve));
export const generateEd25519PrivateKey: typeof IsoCrypto.generateEd25519PrivateKey = async () =>
    toBufferOutput(await IsoCrypto.generateEd25519PrivateKey());
/**
 * With `raw`, the output is the input's bytes, a plain `Uint8Array` as in iso-crypto 4.
 *
 * @param input - text to hash
 * @param [algorithm] - hash algorithm to use, defaults to SHA256
 * @returns hashed output
 */
export const hash: typeof IsoCrypto.hash = async (input, algorithm) => {
    const hashed = await IsoCrypto.hash(input, algorithm);
    return algorithm === 'raw' ? hashed : toBufferOutput(hashed);
};
export const hmac: typeof IsoCrypto.hmac = async (params, options) =>
    toBufferOutput(await IsoCrypto.hmac(params, options));
export const randomBytes: typeof IsoCrypto.randomBytes = async size =>
    toBufferOutput(await IsoCrypto.randomBytes(size));
export const signEd25519: typeof IsoCrypto.signEd25519 = async params =>
    toBufferOutput(await IsoCrypto.signEd25519(params));
