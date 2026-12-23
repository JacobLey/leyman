import type * as Ecdh from '#internal/iso/ecdh/types.js';
import { createECDH } from 'node:crypto';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { encode, generateEccPrivateKey } from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as BrowserEcdh from '#internal/iso/ecdh/browser.js';
import * as NodeEcdh from '#internal/iso/ecdh/node.js';

const curves = [
    ['p256', 'prime256v1'],
    ['p384', 'secp384r1'],
    ['p521', 'secp521r1'],
] as const;

suite('Ecdh', () => {
    test('types', () => {
        expectTypeOf(BrowserEcdh.ecdhParty).toEqualTypeOf<typeof Ecdh.ecdhParty>();
        expectTypeOf(NodeEcdh.ecdhParty).toEqualTypeOf<typeof Ecdh.ecdhParty>();
    });

    for (const [name, { ecdhParty }] of [
        ['Browser', BrowserEcdh],
        ['Node', NodeEcdh],
    ] as const) {
        for (const [curve, opensslName] of curves) {
            test(`${name} matches node:crypto on ${curve}`, async () => {
                const other = createECDH(opensslName);
                const otherPublicKey = other.generateKeys();
                const privateKey = await generateEccPrivateKey(curve);
                const expected = createECDH(opensslName);
                expected.setPrivateKey(privateKey);

                const party = ecdhParty(privateKey, curve);

                expect(encode(party.getPublicKey('uncompressed'), 'hex')).to.equal(
                    expected.getPublicKey('hex')
                );
                expect(encode(party.getPublicKey('compressed'), 'hex')).to.equal(
                    expected.getPublicKey('hex', 'compressed')
                );
                expect(
                    encode(await party.computeSecret(new Uint8Array(otherPublicKey)), 'hex')
                ).to.equal(expected.computeSecret(otherPublicKey).toString('hex'));
            });
        }
    }
});
