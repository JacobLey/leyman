import type * as Encrypt from './types.js';
import { decodeCopy } from '#encode';
import { hash } from '#hash';
import { aesDecrypt, aesEncrypt } from '#internal/iso/aes/browser.js';
import { decodeAdditionalData } from '#internal/iso/lib/additional-data.js';
import { decryptionError } from '#internal/iso/lib/decrypt-errors.js';
import { fitKey, isKeyFitted } from '#internal/iso/lib/fit-key.js';
import { checkOptions, checkParams, readEncryption, readHash } from '#internal/iso/lib/options.js';
import { decodeMessage } from '#internal/iso/lib/received-text.js';
import { filledSecret } from '#internal/iso/lib/secret.js';
import { encryptionMeta } from '#internal/iso/lib/size-meta.js';
import { defaultEncryption, defaultHash } from '#internal/iso/lib/types.js';
import { randomBytes } from '#random';

export const encrypt: (typeof Encrypt)['encrypt'] = async (params, options = {}) => {
    const { data, secret } = checkParams(params, "encrypt's params");
    checkOptions(options, "encrypt's options");
    const {
        encryption: encryptionOption = defaultEncryption,
        hash: hashOption = defaultHash,
        additionalData,
        unsafeFitKey,
        unsafeEmptySecret,
    } = options;
    const encryption = readEncryption(encryptionOption);
    const hashAlgorithm = readHash(hashOption);
    const sizes = encryptionMeta(encryption);
    const shouldFitKey = isKeyFitted(unsafeFitKey, encryption);
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedSecret = filledSecret(decodeCopy(secret), unsafeEmptySecret);
    const decodedData = decodeCopy(data);

    const [iv, secretHash] = await Promise.all([
        randomBytes(sizes.iv),
        hash(decodedSecret, hashAlgorithm),
    ]);

    const encrypted = await aesEncrypt(
        {
            iv,
            content: decodedData,
            key: fitKey(secretHash, encryption, hashAlgorithm, shouldFitKey),
            additionalData: aad,
        },
        encryption
    );
    return { encrypted, iv };
};
export const decrypt: (typeof Encrypt)['decrypt'] = async (params, options = {}) => {
    const { encrypted, iv, secret } = checkParams(params, "decrypt's params");
    checkOptions(options, "decrypt's options");
    const {
        encryption: encryptionOption = defaultEncryption,
        hash: hashOption = defaultHash,
        additionalData,
        unsafeFitKey,
        unsafeEmptySecret,
    } = options;
    const encryption = readEncryption(encryptionOption);
    const hashAlgorithm = readHash(hashOption);
    const shouldFitKey = isKeyFitted(unsafeFitKey, encryption);
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedSecret = filledSecret(decodeCopy(secret), unsafeEmptySecret);
    const decodedIv = decodeMessage(iv);
    const content = decodeMessage(encrypted);

    const hashedSecret = await hash(decodedSecret, hashAlgorithm);

    return aesDecrypt(
        {
            content,
            key: fitKey(hashedSecret, encryption, hashAlgorithm, shouldFitKey),
            iv: decodedIv,
            additionalData: aad,
        },
        encryption,
        cause => decryptionError(encryption, decodedIv, content, cause)
    );
};
