import type {
    ContextualDescribe,
    EntrypointAfterAllHook,
    EntrypointAfterEachHook,
    EntrypointBeforeAllHook,
    EntrypointBeforeEachHook,
    EntrypointTest,
} from './lib/types.js';
import * as vitest from 'vitest';
import { createVitestChain } from './lib/vitest-chain.js';

// Each export's type is written out: TypeScript's declaration of `export const { test } = chain` has no doc comment that an
// editor shows
const chain = createVitestChain(vitest);

/**
 * Wrapper around Vitest's `describe`/`suite`.
 *
 * Ensures suites are not declared while a hook/test is executing.
 */
export const describe: ContextualDescribe = chain.describe;
/**
 * Wrapper around Vitest's `beforeAll`.
 *
 * Context returned from this method will be propagated to chained hooks/tests.
 */
export const beforeAll: EntrypointBeforeAllHook = chain.beforeAll;
/**
 * Wrapper around Vitest's `beforeEach`.
 *
 * Context returned from this method will be propagated to chained hooks/tests.
 */
export const beforeEach: EntrypointBeforeEachHook = chain.beforeEach;
/**
 * Wrapper around Vitest's `test`/`it`.
 *
 * Ensures tests are not declared while a hook/test is executing.
 */
export const test: EntrypointTest = chain.test;
/**
 * Wrapper around Vitest's `afterEach`.
 *
 * Context returned from this method will be propagated to chained hooks/tests.
 */
export const afterEach: EntrypointAfterEachHook = chain.afterEach;
/**
 * Wrapper around Vitest's `afterAll`.
 *
 * Context returned from this method will be propagated to chained hooks/tests.
 */
export const afterAll: EntrypointAfterAllHook = chain.afterAll;
/**
 * Errors a chained hook or test fails with, re-exported from `test-chain-core` so they can be imported from here.
 */
export { HookContextError, HookOrderError } from 'test-chain-core';
export { describe as suite, test as it };
