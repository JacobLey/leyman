import type * as BufferOutputs from './types.js';
// eslint-disable-next-line n/prefer-global/buffer -- Imported, as the package's source assumes no Node.js globals
import { Buffer } from 'node:buffer';

export const toBufferOutput: (typeof BufferOutputs)['toBufferOutput'] = ({
    buffer,
    byteLength,
    byteOffset,
}) => Buffer.from(buffer, byteOffset, byteLength);
