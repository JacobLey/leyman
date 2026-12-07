import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    computeFingerprint,
    computeIdentity,
    IdempotencyKeysHeaderValueError,
    IdempotencyKeysOptionError,
} from 'idempotency-keys';
import { suite, test } from 'mocha-chain';
import { vectors } from '#test/helpers/vectors.js';

const encoder = new TextEncoder();

suite('Hashes', () => {
    suite('computeIdentity', () => {
        for (const { description, identity, ...input } of vectors.identities) {
            test(`Hashes ${description}`, async () => {
                expect(await computeIdentity(input)).to.equal(identity);
            });
        }

        test('Resolves to hex', () => {
            expectTypeOf(computeIdentity).returns.toEqualTypeOf<Promise<string>>();
        });

        for (const part of ['scope', 'operation', 'key'] as const) {
            test(`Rejects a ${part} that isn't well-formed, rather than hash it as U+FFFD`, async () => {
                await expect(
                    computeIdentity({ scope: 's', operation: 'o', key: 'k', [part]: 'a\u{D800}' })
                )
                    .to.be.rejectedWith(IdempotencyKeysOptionError, 'must be well-formed Unicode')
                    .and.eventually.have.property('option', part);
            });
        }
    });

    suite('computeFingerprint', () => {
        for (const { description, fingerprint, ...input } of vectors.fingerprints) {
            test(`Hashes ${description}`, async () => {
                expect(await computeFingerprint(input)).to.equal(fingerprint);
            });
        }

        test('Hashes a body given as bytes as its UTF-8 string', async () => {
            const [vector] = vectors.fingerprints;
            const { fingerprint, ...input } = vector!;
            expect(
                await computeFingerprint({ ...input, body: encoder.encode(input.body) })
            ).to.equal(fingerprint);
        });

        test('Hashes named headers the same whatever order they are listed in', async () => {
            const vector = vectors.fingerprints.find(({ description }) =>
                description.startsWith('named headers are hashed')
            )!;
            const { fingerprint, ...input } = vector;
            expect(
                await computeFingerprint({ ...input, named: ['accept', 'content-type'] })
            ).to.equal(fingerprint);
        });

        for (const [part, value] of [
            ['method', 'P\u{DC00}'],
            ['target', '/\u{D800}'],
            ['named', ['x-a', '\u{DBFF}']],
        ] as const) {
            test(`Rejects a ${part} that isn't well-formed, rather than hash it as U+FFFD`, async () => {
                await expect(
                    computeFingerprint({
                        method: 'POST',
                        target: '/notes',
                        headers: [],
                        named: [],
                        body: '',
                        [part]: value,
                    })
                )
                    .to.be.rejectedWith(IdempotencyKeysOptionError, 'must be well-formed Unicode')
                    .and.eventually.have.property('option', part);
            });
        }

        for (const method of ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT']) {
            test(`Upper-cases ${method} in any case, as fetch does`, async () => {
                const input = { target: '/notes', headers: [], named: [], body: '' };
                expect(
                    await computeFingerprint({ ...input, method: method.toLowerCase() })
                ).to.equal(await computeFingerprint({ ...input, method }));
            });
        }

        test('Hashes a named header value of U+00FF, the highest byte', async () => {
            expect(
                await computeFingerprint({
                    method: 'POST',
                    target: '/notes',
                    headers: [['x-name', '\u{FF}']],
                    named: ['x-name'],
                    body: '',
                })
            ).to.match(/^[\da-f]{64}$/v);
        });

        test('Rejects a named header value above U+00FF, which no request can hold', async () => {
            await expect(
                computeFingerprint({
                    method: 'POST',
                    target: '/notes',
                    headers: [['x-name', 'ñandú 🐦']],
                    named: ['x-name'],
                    body: '',
                })
            ).to.be.rejectedWith(IdempotencyKeysHeaderValueError);
        });

        test('Takes the headers of a Request as they are', async () => {
            const vector = vectors.fingerprints.find(({ description }) =>
                description.startsWith('repeated values')
            )!;
            const { fingerprint, headers, ...input } = vector;
            expect(
                await computeFingerprint({
                    ...input,
                    headers: new Headers(headers as [string, string][]),
                })
            ).to.equal(fingerprint);
        });
    });
});
