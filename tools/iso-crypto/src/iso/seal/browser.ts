import type { Primitives } from './message.js';
import type * as Seal from './types.js';
import { aesDecrypt, aesEncrypt } from '#internal/iso/aes/browser.js';
import { generateEccPrivateKey } from '#internal/iso/ecc/browser.js';
import { ecdhParty } from '#internal/iso/ecdh/browser.js';
import { hmac } from '#internal/iso/hmac/browser.js';
import { openWith, sealWith } from './message.js';

const primitives: Primitives = { aesDecrypt, aesEncrypt, ecdhParty, generateEccPrivateKey, hmac };

export const seal: (typeof Seal)['seal'] = async (params, options = {}) =>
    sealWith(primitives, params, options);
export const open: (typeof Seal)['open'] = async (params, options = {}) =>
    openWith(primitives, params, options);
