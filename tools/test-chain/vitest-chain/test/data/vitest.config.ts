/**
 * Vitest config for `out-of-scope.ts`, run by `out-of-scope.spec.ts` in its own Vitest process.
 *
 * The timeout is short, so that a hook waiting for context that never resolves fails fast.
 */
export default {
    test: {
        include: ['dist-test/data/out-of-scope.js'],
        testTimeout: 1000,
        hookTimeout: 1000,
        sequence: { hooks: 'list' },
        experimental: { viteModuleRunner: false },
    },
};
