import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { TurboLifecycleError } from '#internal/lib/errors.js';
import { JsoncEditor, parseJsonc } from '#internal/lib/jsonc.js';

suite('jsonc', () => {
    suite('parseJsonc', () => {
        test('Allows comments and trailing commas', () => {
            expect(parseJsonc('{\n  // comment\n  "a": [1,],\n}', 'turbo.json')).to.deep.equal({
                a: [1],
            });
        });

        test('Names the file and the error', () => {
            expect(() => parseJsonc('{ "a" 1 }', 'turbo.json')).to.throw(
                TurboLifecycleError,
                'Failed to parse turbo.json: ColonExpected at offset 6'
            );
        });
    });

    suite('JsoncEditor', () => {
        test('Indents inserted values like the file', () => {
            const editor = new JsoncEditor('{\n    "a": 1\n}\n');
            editor.set(['b'], [2]);

            expect(editor.text).to.equal('{\n    "a": 1,\n    "b": [\n        2\n    ]\n}\n');
        });

        test('Indents with tabs in a file indented with tabs', () => {
            const editor = new JsoncEditor('{\n\t"a": 1\n}\n');
            editor.set(['b'], 2);

            expect(editor.text).to.equal('{\n\t"a": 1,\n\t"b": 2\n}\n');
        });

        test('Keeps Windows line endings', () => {
            const editor = new JsoncEditor('{\r\n  "a": 1\r\n}\r\n');
            editor.set(['b'], 2);

            expect(editor.text).to.equal('{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n');
        });

        test('Indents with two spaces in a file on one line', () => {
            const editor = new JsoncEditor('{}');
            editor.set(['a'], [1]);

            expect(editor.text).to.equal('{\n  "a": [\n    1\n  ]\n}');

            // Spaces within the line aren't indentation
            const spaced = new JsoncEditor('{ "a": 1 }');
            spaced.set(['b'], [2]);

            expect(spaced.text).to.equal('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
        });

        suite('setList', () => {
            test('Appends elements, keeping the comments in the list', () => {
                const editor = new JsoncEditor('{\n  "a": [\n    // x\n    "x"\n  ]\n}\n');
                editor.setList(['a'], ['x'], ['x', 'y']);

                expect(editor.text).to.equal('{\n  "a": [\n    // x\n    "x",\n    "y"\n  ]\n}\n');
            });

            test('Appends after every element there is', () => {
                const editor = new JsoncEditor('{\n  "a": [\n    "x",\n    "y"\n  ]\n}\n');
                editor.setList(['a'], ['x', 'y'], ['x', 'y', 'z']);

                expect(JSON.parse(editor.text)).to.deep.equal({ a: ['x', 'y', 'z'] });
            });

            test('Replaces a list that loses elements', () => {
                const editor = new JsoncEditor(
                    '{\n  "a": [\n    // x\n    "x",\n    "y",\n    "z"\n  ]\n}\n'
                );
                editor.setList(['a'], ['x', 'y', 'z'], ['x', 'z', 'w']);

                expect(JSON.parse(editor.text)).to.deep.equal({ a: ['x', 'z', 'w'] });
            });

            test('Removes the last element of a list on one line', () => {
                const editor = new JsoncEditor('{ "a": ["x", "y"], "b": 1 }\n');
                editor.setList(['a'], ['x', 'y'], ['x']);

                expect(JSON.parse(editor.text)).to.deep.equal({ a: ['x'], b: 1 });
            });

            test('Leaves an unchanged list as it is', () => {
                const text = '{ "a": ["x", /* y */ "y"] }\n';
                const editor = new JsoncEditor(text);
                editor.setList(['a'], ['x', 'y'], ['x', 'y']);

                expect(editor.text).to.equal(text);
            });

            test('Appends to an empty list', () => {
                const editor = new JsoncEditor('{\n  "a": []\n}\n');
                editor.setList(['a'], [], ['x']);

                expect(JSON.parse(editor.text)).to.deep.equal({ a: ['x'] });
            });
        });
    });
});
