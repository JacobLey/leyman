import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { removeHeader } from '#internal/lib/standalone-header.js';

suite('removeHeader', () => {
    const body = 'function validate20(data){return true;}';

    test('Cuts the header, with or without newlines', () => {
        for (const newline of ['', '\n']) {
            const header = [
                '"use strict";',
                'module.exports = validate20;',
                'module.exports.default = validate20;',
                '',
            ].join(newline);
            expect(removeHeader(`${header}${body}`, 'validate20', newline)).to.equal(body);
        }
    });

    test('Rejects code with any other header', () => {
        expect(() =>
            removeHeader(`"use strict";export default validate20;${body}`, 'validate20', '')
        ).to.throw(
            `standaloneModule doesn't recognise the code this version of Ajv generates: it doesn't start with ${JSON.stringify('"use strict";module.exports = validate20;module.exports.default = validate20;')}`
        );
    });
});
