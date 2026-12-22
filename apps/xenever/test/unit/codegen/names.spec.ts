import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { camelCase, Names, pascalCase } from '#internal/lib/codegen/names.js';

const reservedValues = [
    'arguments',
    'await',
    'break',
    'case',
    'catch',
    'class',
    'const',
    'continue',
    'debugger',
    'default',
    'delete',
    'do',
    'else',
    'enum',
    'eval',
    'export',
    'extends',
    'false',
    'finally',
    'for',
    'function',
    'if',
    'implements',
    'import',
    'in',
    'Infinity',
    'instanceof',
    'interface',
    'let',
    'NaN',
    'new',
    'null',
    'Number',
    'package',
    'private',
    'protected',
    'public',
    'return',
    'static',
    'super',
    'switch',
    'this',
    'throw',
    'true',
    'try',
    'typeof',
    'undefined',
    'var',
    'void',
    'while',
    'with',
    'x',
    'yield',
];

const reservedTypes = [
    'any',
    'bigint',
    'boolean',
    'never',
    'number',
    'object',
    'string',
    'symbol',
    'unknown',
];

suite('Names', () => {
    test('Reserves every word a const can not be named', () => {
        const values = new Names('value');
        for (const word of reservedValues) {
            expect(values.isFree(word), word).to.equal(false);
        }
        expect(values.isFree('string')).to.equal(true);
    });

    test('Reserves the reserved words and built-in type names for types', () => {
        const types = new Names('type');
        for (const word of [...reservedValues, ...reservedTypes]) {
            expect(types.isFree(word), word).to.equal(false);
        }
        expect(types.isFree('Order')).to.equal(true);
    });

    test('Lowers the leading capitals of a camelCase identifier, all but the last before a lowercase letter', () => {
        expect(camelCase('USState')).to.equal('usState');
        expect(camelCase('URL')).to.equal('url');
        expect(camelCase('ABc')).to.equal('aBc');
    });

    test('Starts an identifier with `_` when its first character can only continue one', () => {
        expect(pascalCase('\u{387}a')).to.equal('_\u{387}a');
    });
});
