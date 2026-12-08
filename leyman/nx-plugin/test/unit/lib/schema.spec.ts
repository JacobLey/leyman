import { expect } from '@leyman/expect';
import { assertOptions } from '@leyman/nx-plugin';
import { suite, test } from 'mocha-chain';

suite('assertOptions', () => {
    test('Accepts valid options', () => {
        expect(() => {
            assertOptions({ coverage: { functions: 50 } }, 'nx.json');
        }).to.not.throw();
    });

    test('Names an unknown option, and the options its object takes', () => {
        expect(() => {
            assertOptions({ coverage: { function: 50 } }, 'nx.json');
        }).to.throw(
            'Invalid @leyman/nx-plugin options in nx.json:\n- options/coverage/function is not an option. options/coverage takes: branches, functions, lines, statements'
        );
    });

    test("Lists a target's options for an unknown one", () => {
        expect(() => {
            assertOptions({ targets: { tsc: { nme: 'build' } } }, 'nx.json');
        }).to.throw(
            '- options/targets/tsc/nme is not an option. options/targets/tsc takes: name, include, exclude'
        );
    });

    test('Lists the top-level options for an unknown one', () => {
        expect(() => {
            assertOptions({ unknown: true }, 'nx.json');
        }).to.throw(
            /^- options\/unknown is not an option\. options takes: targets, configs, scripts, coverage, checkPackage, inputs, namedInputs$/mv
        );
    });

    test('Gives other problems as the schema states them', () => {
        expect(() => {
            assertOptions({ coverage: { lines: 101 } }, 'nx.json');
        }).to.throw('- options/coverage/lines must be <= 100');
    });
});
