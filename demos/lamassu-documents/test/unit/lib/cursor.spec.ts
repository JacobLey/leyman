import { createCursorSeal } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

/**
 * A secret of one byte repeated.
 *
 * @param byte - the value of every byte
 * @param length - how many bytes, 32 for AES-256
 * @returns a secret that tests can tell apart by its byte
 */
const secretOf = (byte: number, length = 32): Uint8Array => {
    const secret = new Uint8Array(length);
    secret.fill(byte);
    return secret;
};

suite('createCursorSeal', () => {
    test('Opens what it sealed, and nothing a client can read', async () => {
        const { seal, open } = createCursorSeal(secretOf(7));
        const sealed = await seal({ id: 1234 });
        expect(sealed).to.match(/^[\w\-]+$/v);
        expect(sealed).not.to.contain('1234');
        // A fresh IV each time, so equal keys don't give equal cursors
        expect(await seal({ id: 1234 })).not.to.equal(sealed);
        expect(open(sealed)).to.deep.equal({ id: 1234 });
    });

    test('Throws on a cursor that was changed, or sealed under another secret', async () => {
        const { seal, open } = createCursorSeal(secretOf(7));
        const sealed = await seal({ id: 1 });
        // Every cursor is 12 bytes of IV, the sealed key and 16 bytes of tag: changing any byte fails the tag
        const bytes = Uint8Array.fromBase64(sealed, { alphabet: 'base64url' });
        bytes.set([bytes[15]! + 1], 15);
        expect(() => open(bytes.toBase64({ alphabet: 'base64url' }))).to.throw(Error);
        expect(() => createCursorSeal(secretOf(8)).open(sealed)).to.throw(Error);
        expect(() => open('')).to.throw(Error);
        expect(() => open('not base64!')).to.throw(Error);
    });

    test('Needs a 32-byte secret', () => {
        expect(() => createCursorSeal(secretOf(7, 16))).to.throw(
            RangeError,
            'The cursor secret must be 32 bytes'
        );
    });
});
