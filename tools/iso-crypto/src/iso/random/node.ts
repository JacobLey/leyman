import type * as Random from './types.js';
import { randomBytes as randomBytesCb } from 'node:crypto';
import { promisify } from 'node:util';
import { ownBytes } from '#internal/iso/lib/bytes-length.js';
import { randomSize } from './size.js';

const randomBytesAsync = promisify(randomBytesCb);

export const randomBytes: (typeof Random)['randomBytes'] = async size =>
    ownBytes(await randomBytesAsync(randomSize(size)));
