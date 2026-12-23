import type { Primitives } from './message.js';
import type * as Seal from './types.js';
import { aesDecrypt, aesEncrypt } from '#internal/iso/aes/node.js';
import { generateEccPrivateKey } from '#internal/iso/ecc/node.js';
import { ecdhParty } from '#internal/iso/ecdh/node.js';
import { hmac } from '#internal/iso/hmac/node.js';
import { openWith, sealWith } from './message.js';

const primitives: Primitives = { aesDecrypt, aesEncrypt, ecdhParty, generateEccPrivateKey, hmac };

export const seal: (typeof Seal)['seal'] = async (params, options = {}) =>
    sealWith(primitives, params, options);
export const open: (typeof Seal)['open'] = async (params, options = {}) =>
    openWith(primitives, params, options);
