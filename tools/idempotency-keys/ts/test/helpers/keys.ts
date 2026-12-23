import type { IdempotencyKeysOptions } from 'idempotency-keys';
import { IdempotencyKeys } from 'idempotency-keys';

/**
 * Keys whose request fails on any failure they report, so a test that doesn't expect one can't miss it.
 *
 * @param options - Options, with `onError` when the test expects a failure
 * @returns An instance on the given store
 */
export const createKeys = ({
    onError = error => {
        throw error;
    },
    ...options
}: Omit<IdempotencyKeysOptions, 'onError'> &
    Partial<Pick<IdempotencyKeysOptions, 'onError'>>): IdempotencyKeys =>
    new IdempotencyKeys({ ...options, onError });
