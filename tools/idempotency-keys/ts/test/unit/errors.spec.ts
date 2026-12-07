import { expect } from '@leyman/expect';
import {
    IdempotencyKeyHeaderError,
    IdempotencyKeysBodyUsedError,
    IdempotencyKeysError,
    IdempotencyKeysHeaderValueError,
    IdempotencyKeysOptionError,
    IdempotencyKeysRenewUnsupportedError,
    IdempotencyKeysResponseError,
} from 'idempotency-keys';
import { IdempotencyKeysReplyError } from 'idempotency-keys/valkey';
import { suite, test } from 'mocha-chain';

suite('Errors', () => {
    // Built in each test, as one thrown while the suite is declared fails no test
    for (const [create, name, message] of [
        [
            () => new IdempotencyKeyHeaderError(['a', 'b']),
            'IdempotencyKeyHeaderError',
            'Invalid Idempotency-Key header: ["a","b"]',
        ],
        [
            () => new IdempotencyKeysOptionError('ttlMs', 0, 'must be positive'),
            'IdempotencyKeysOptionError',
            'Invalid ttlMs 0: must be positive',
        ],
        [
            () => new IdempotencyKeysHeaderValueError('x-name', 'ñandú 🐦'),
            'IdempotencyKeysHeaderValueError',
            'Header x-name holds a character above U+00FF: "ñandú 🐦"',
        ],
        [
            () => new IdempotencyKeysBodyUsedError(),
            'IdempotencyKeysBodyUsedError',
            'The request body was already read: handle() needs it unread',
        ],
        [
            () => new IdempotencyKeysReplyError(),
            'IdempotencyKeysReplyError',
            'The Valkey connection replied with text: its eval must reply with bytes, e.g. ioredis callBuffer',
        ],
        [
            () => new IdempotencyKeysResponseError(600, 'too high'),
            'IdempotencyKeysResponseError',
            "A response with status 600 can't be replayed: too high",
        ],
        [
            () => new IdempotencyKeysRenewUnsupportedError(),
            'IdempotencyKeysRenewUnsupportedError',
            'The store has no renew operation, so an attempt on it can not be renewed',
        ],
    ] as const) {
        test(`${name} is named, and says what went wrong`, () => {
            const error = create();
            expect(error).to.be.an.instanceOf(IdempotencyKeysError);
            expect(error).to.include({ name, message });
        });
    }
});
