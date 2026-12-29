import * as fc from 'fast-check';

/**
 * A property whose predicate is asynchronous, on every fast-check the peer range allows. fast-check 4 awaits only
 * `asyncProperty`'s predicate: its `property` takes the promise as a failure. fast-check 5 awaits both, and keeps
 * `asyncProperty` as a deprecated name for `property`.
 */
// eslint-disable-next-line @typescript-eslint/no-deprecated -- the only name that awaits its predicate on fast-check 4
export const asyncProperty: typeof fc.property = fc.asyncProperty;
