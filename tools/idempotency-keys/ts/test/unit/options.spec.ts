import type { IdempotencyKeysOptions, IdempotencyStore } from 'idempotency-keys';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    defaultRespondPolicy,
    IdempotencyKeys,
    IdempotencyKeysError,
    IdempotencyKeysOptionError,
} from 'idempotency-keys';
import { suite, test } from 'mocha-chain';

/**
 * A store these tests never reach, as every option is checked first.
 */
const store: IdempotencyStore = {
    claim: async () => {
        throw new Error('Unreachable');
    },
    complete: async () => {
        throw new Error('Unreachable');
    },
    release: async () => {
        throw new Error('Unreachable');
    },
};

const fingerprint = '0'.repeat(64);

const onError = (error: unknown): void => {
    throw error;
};

suite('Options', () => {
    for (const [option, value] of [
        ['ttlMs', 0],
        ['ttlMs', 1.5],
        ['ttlMs', Number.NaN],
        ['ttlMs', Number.POSITIVE_INFINITY],
        ['leaseMs', 0],
        ['leaseMs', -1],
        ['waitMs', -1],
        ['waitMs', 0.5],
    ] as const) {
        test(`Rejects ${option} of ${value}`, () => {
            expect(() => new IdempotencyKeys({ store, onError, [option]: value }))
                .to.throw(IdempotencyKeysOptionError)
                .with.property('option', option);
        });
    }

    test('Rejects a leaseMs not below ttlMs', () => {
        expect(() => new IdempotencyKeys({ store, onError, ttlMs: 1000, leaseMs: 1000 }))
            .to.throw(IdempotencyKeysOptionError, 'Invalid leaseMs 1000: must be less than ttlMs')
            .with.property('option', 'leaseMs');
    });

    test("Rejects a fingerprint header name that isn't well-formed Unicode", () => {
        expect(
            () => new IdempotencyKeys({ store, onError, fingerprintHeaders: ['x-a', 'x-\u{D800}'] })
        )
            .to.throw(IdempotencyKeysOptionError, 'must be well-formed Unicode')
            .with.property('option', 'fingerprintHeaders');
    });

    test('Requires somewhere to report failures', () => {
        expectTypeOf<IdempotencyKeysOptions>().toHaveProperty('onError').toBeFunction();
        expectTypeOf<{ store: IdempotencyStore }>().not.toExtend<IdempotencyKeysOptions>();
    });

    test('Accepts a waitMs of 0', () => {
        expect(new IdempotencyKeys({ store, onError, waitMs: 0 })).to.be.instanceOf(
            IdempotencyKeys
        );
    });

    for (const part of ['scope', 'operation', 'key'] as const) {
        test(`Rejects an empty ${part}`, async () => {
            const keys = new IdempotencyKeys({ store, onError });
            await expect(
                keys.begin({ scope: 's', operation: 'o', key: 'k', [part]: '', fingerprint })
            )
                .to.be.rejectedWith(
                    IdempotencyKeysOptionError,
                    `Invalid ${part} "": must not be empty`
                )
                .and.eventually.have.property('option', part);
        });
    }

    for (const part of ['scope', 'operation', 'key'] as const) {
        test(`Rejects a ${part} that isn't well-formed Unicode`, async () => {
            const keys = new IdempotencyKeys({ store, onError });
            await expect(
                keys.begin({
                    scope: 's',
                    operation: 'o',
                    key: 'k',
                    [part]: 'a\u{D800}',
                    fingerprint,
                })
            )
                .to.be.rejectedWith(IdempotencyKeysOptionError, 'must be well-formed Unicode')
                .and.eventually.have.property('option', part);
        });
    }

    test('Says what a duration must be', () => {
        expect(() => new IdempotencyKeys({ store, onError, waitMs: -1 }))
            .to.throw(IdempotencyKeysError)
            .with.property(
                'message',
                'Invalid waitMs -1: must be a whole number of milliseconds of at least 0'
            );
    });

    suite('defaultRespondPolicy', () => {
        const body = new Uint8Array();

        test('Releases a 429', () => {
            expect(defaultRespondPolicy({ status: 429, headers: [], body })).to.equal('release');
        });

        for (const status of [200, 201, 400, 409, 500, 503]) {
            test(`Completes a ${status}`, () => {
                expect(defaultRespondPolicy({ status, body, headers: [] })).to.equal('complete');
            });
        }

        test('Is typed as a choice of two', () => {
            expectTypeOf(defaultRespondPolicy).returns.toEqualTypeOf<'complete' | 'release'>();
        });
    });
});
