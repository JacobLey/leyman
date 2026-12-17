import type { CursorSeal } from 'lamassu';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * A document's position, as a cursor names it: its key, and in a newest-first page its `createdAt`.
 */
export interface DocumentPosition {
    readonly id: number;
    readonly createdAt?: number;
}

const secretLength = 32;
const ivLength = 12;
const tagLength = 16;

/**
 * Seals page cursors with AES-256-GCM under the app's secret. A cursor names the last document a page looked at, which
 * may be one the user can't see, and in a newest-first page holds when it was created; it comes back from the client:
 * sealed, the client can neither read it nor forge one, since a changed cursor fails GCM's tag and `open` throws.
 *
 * @param secret - 32 bytes the app keeps to itself, the same for every request that may get a cursor back
 * @returns the seal to hand `gate.page` and `gate.countVisible` as `cursor`
 * @throws {RangeError} when the secret isn't 32 bytes
 */
export const createCursorSeal = (secret: Uint8Array): CursorSeal<DocumentPosition> => {
    if (secret.byteLength !== secretLength) {
        throw new RangeError('The cursor secret must be 32 bytes');
    }
    return {
        seal: key => {
            const iv = randomBytes(ivLength);
            const cipher = createCipheriv('aes-256-gcm', secret, iv);
            const sealed = Buffer.concat([
                cipher.update(JSON.stringify(key), 'utf8'),
                cipher.final(),
            ]);
            return Buffer.concat([iv, sealed, cipher.getAuthTag()]).toBase64({
                alphabet: 'base64url',
                omitPadding: true,
            });
        },
        open: cursor => {
            const bytes = Uint8Array.fromBase64(cursor, { alphabet: 'base64url' });
            const decipher = createDecipheriv(
                'aes-256-gcm',
                secret,
                bytes.subarray(0, ivLength)
            ).setAuthTag(bytes.subarray(-tagLength));
            const opened = Buffer.concat([
                decipher.update(bytes.subarray(ivLength, -tagLength)),
                decipher.final(),
            ]);
            // Sealed by this app, so it is the JSON of a position; the gate checks its values anyway
            return JSON.parse(opened.toString('utf8')) as unknown;
        },
    };
};
