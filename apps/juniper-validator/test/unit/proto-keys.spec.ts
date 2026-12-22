import type * as AjvModule from 'ajv/dist/2020.js';
import { createRequire } from 'node:module';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { checkProtoKeys } from '#internal/lib/proto-keys.js';

/**
 * Loads a copy of Ajv of its own, as a project with two installed has.
 *
 * @returns an instance of the copy's class
 */
const createSecondAjv = (): AjvModule.Ajv2020 => {
    const require = createRequire(import.meta.url);
    const loaded = { ...require.cache };
    for (const path of Object.keys(loaded)) {
        Reflect.deleteProperty(require.cache, path);
    }
    const second = require('ajv/dist/2020.js') as typeof AjvModule;
    Object.assign(require.cache, loaded);
    return new second.Ajv2020();
};

suite('checkProtoKeys', () => {
    test('Rejects what another copy of Ajv compiled, whose references it would miss', () => {
        const ajv = createSecondAjv();
        expect(() => {
            checkProtoKeys(ajv, ajv.compile({ type: 'string' }), false);
        }).to.throw(TypeError, 'so two copies of Ajv are loaded');
    });
});
