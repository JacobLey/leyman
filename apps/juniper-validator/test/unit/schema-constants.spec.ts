import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { removeUnreadSchemas } from '#internal/lib/schema-constants.js';

suite('removeUnreadSchemas', () => {
    const unread = 'const schema31 = {"type":"string"};';
    const read = 'const schema32 = {"const":{"a":1}};';
    const body = 'function validate20(data){return isDeepEqual(data, schema32.const);}';
    const declarations = new Map([
        ['schema31', unread],
        ['schema32', read],
    ]);

    test('Cuts a declaration whose name is read nowhere, and keeps one that is read', () => {
        expect(removeUnreadSchemas(`${unread}${read}${body}`, declarations)).to.equal(
            `${read}${body}`
        );
    });

    test('Keeps a declaration whose text occurs more than once', () => {
        const empty = 'const schema33 = {};';
        const code = `${empty}function validate20(data){return data === "${empty}";}`;
        expect(removeUnreadSchemas(code, new Map([['schema33', empty]]))).to.equal(code);
    });

    test('Keeps a declaration whose name occurs anywhere else, a string included', () => {
        const code = `${unread}function validate20(data){return data === "schema31";}`;
        expect(removeUnreadSchemas(code, declarations)).to.equal(code);
    });

    test('A longer name is not a read of a shorter one', () => {
        const short = 'const schema3 = {"type":"string"};';
        expect(
            removeUnreadSchemas(`${short}${read}${body}`, new Map([['schema3', short]]))
        ).to.equal(`${read}${body}`);
    });

    test('Leaves code without the declaration as it is', () => {
        expect(removeUnreadSchemas(body, declarations)).to.equal(body);
    });
});
