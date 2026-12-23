import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as Derive from './types.js';
import { decode, decodeCopy } from '#encode';
import { checkParams } from '#internal/iso/lib/options.js';
import { filledSecret } from '#internal/iso/lib/secret.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { readDeriveOptions } from './options.js';

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async (params, options = {}) => {
    const { secret, salt } = checkParams(params, "deriveKey's params");
    const derive = readDeriveOptions(options);
    const name = derive.algorithm;
    const hash = hashAlgorithm(derive.hash);

    const decodedSecret = filledSecret(decode(secret), derive.unsafeEmptySecret);
    const decodedSalt = decodeCopy(salt);

    const key = await subtleCrypto().importKey('raw', decodedSecret, name, false, ['deriveBits']);

    const algorithm: HkdfParams | Pbkdf2Params =
        derive.algorithm === 'HKDF'
            ? { name, hash, salt: decodedSalt, info: derive.info }
            : { name, hash, salt: decodedSalt, iterations: derive.iterations };

    const bits = await subtleCrypto().deriveBits(algorithm, key, derive.size);
    return new Uint8Array(bits);
};
