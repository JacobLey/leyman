import { fileURLToPath } from 'node:url';

/**
 * Mocha config that fails the runs Mocha passes by default without having tested what they claim to: one with no tests,
 * one narrowed by `.only`, and those `mocha-guard.js` describes.
 */
export default {
    'fail-zero': true,
    'forbid-only': true,
    // Mocha resolves a relative path from the directory it runs in
    require: [fileURLToPath(import.meta.resolve('./mocha-guard.js'))],
};
