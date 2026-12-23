import { expect } from 'chai';
import { suite, test } from 'mocha';
import { assertIsPackageJson } from '#internal/lib/package-json-schema.js';

suite('assertIsPackageJson', () => {
    test('is package.json', () => {
        expect(() => {
            assertIsPackageJson({
                name: '<name>',
                dependencies: {
                    foo: '<foo>',
                    bar: '<bar>',
                },
                optionalDependencies: {
                    abc: '<xyz>',
                },
                extra: true,
            });
        }).not.to.throw();
    });

    test('is not package.json', () => {
        expect(() => {
            assertIsPackageJson({
                dependencies: {
                    foo: '<foo>',
                    bar: '<bar>',
                },
            });
        })
            .to.throw(Error, 'Not a valid package.json file')
            .with.property('message')
            .that.includes('name is missing');
    });

    test('Name and engines.node must be strings, in an engines object', () => {
        for (const [packageJson, problem] of [
            [{ name: 1 }, 'name must be a string'],
            [{ name: '<name>', engines: '>=22' }, 'engines must be an object'],
            [{ name: '<name>', engines: { node: 22 } }, 'engines.node must be a string'],
        ] as const) {
            expect(() => {
                assertIsPackageJson(packageJson);
            }).to.throw(Error, `Not a valid package.json file: ${problem}`);
        }
    });

    test('Must be an object', () => {
        for (const packageJson of [null, undefined, 'package.json', ['name']]) {
            expect(() => {
                assertIsPackageJson(packageJson);
            }).to.throw(Error, 'Not a valid package.json file: it must be an object');
        }
    });

    test('Names every problem', () => {
        expect(() => {
            assertIsPackageJson({ engines: { node: 22 }, dependencies: { foo: 1 } });
        }).to.throw(
            Error,
            'Not a valid package.json file: name is missing, engines.node must be a string, dependencies.foo must be a string'
        );
    });

    test('Dependency versions must be strings', () => {
        expect(() => {
            assertIsPackageJson({
                name: '<name>',
                devDependencies: {
                    foo: 123,
                },
            });
        })
            .to.throw(Error, 'Not a valid package.json file')
            .with.property('message')
            .that.includes('devDependencies.foo must be a string');
    });
});
