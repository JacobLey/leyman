/**
 * Vitest config for the fixtures in this directory, each run by a spec in its own Vitest process.
 *
 * The timeout is short, so that a hook waiting for context that never resolves fails fast.
 */
export default {
    test: {
        include: ['dist-test/data/*.js'],
        exclude: ['dist-test/data/vitest.config.js'],
        testTimeout: 1000,
        hookTimeout: 1000,
        sequence: { hooks: 'list' },
        experimental: { viteModuleRunner: false },
    },
};
