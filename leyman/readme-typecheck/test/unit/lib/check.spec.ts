import type { Context } from 'mocha';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { checkReadme } from '@leyman/readme-typecheck';
import { suite, test } from 'mocha-chain';

const packageRoot = Path.join(import.meta.dirname, '../../../test/data/package');

suite('checkReadme', () => {
    test('Compiles every TypeScript block against the package', function (this: Context) {
        // Parsing TypeScript's libs takes seconds
        this.timeout(30_000);
        expect(checkReadme({ packageRoot, readme: 'README.md' })).to.deep.equal({
            checked: 6,
            ignored: 1,
            problems: [],
        });
    });

    test('Locates each error in the README', function (this: Context) {
        this.timeout(30_000);
        expect(checkReadme({ packageRoot, readme: 'wrong.md' })).to.deep.equal({
            checked: 8,
            ignored: 0,
            problems: [
                "wrong.md:10:5 - error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.",
                "wrong.md:16:12 - error TS2305: Module '\"fixture-package\"' has no exported member 'subtract'.",
                "wrong.md:20:25 - error TS2304: Cannot find name 'notDeclared'.",
                'wrong.md:31:1: expected errors 2345, got none',
                [
                    'wrong.md:41:1: expected errors 2345, got 2554',
                    '    wrong.md:44:13 - error TS2554: Expected 2 arguments, but got 3.',
                ].join('\n'),
                'wrong.md:52:23 - error TS1110: Type expected.',
                "wrong.md:62:15 - error TS1484: 'Operands' is a type and must be imported using a type-only import when 'verbatimModuleSyntax' is enabled.",
                "wrong.md:71:23 - error TS2304: Cannot find name 'Missing'.",
            ],
        });
    });

    test('Reads only the directives it supports', () => {
        expect(checkReadme({ packageRoot, readme: 'directives.md' })).to.deep.equal({
            checked: 1,
            ignored: 0,
            problems: [
                'directives.md:4:1: a twoslash comment is all hidden, so it needs no // ---cut---',
                'directives.md:13:1: a block takes one @errors or @noErrors',
                'directives.md:21:1: readme-typecheck reads only "// @errors: <codes>", "// @noErrors" and "// @filename: <name>", not // @filename: ../escape.ts',
                'directives.md:29:1: readme-typecheck reads only "// @errors: <codes>", "// @noErrors" and "// @filename: <name>", not // @errors: none',
                'directives.md:37:1: readme-typecheck reads only "// @errors: <codes>", "// @noErrors" and "// @filename: <name>", not // @noErrors: 2345',
                'directives.md:45:1: readme-typecheck reads only "// @errors: <codes>", "// @noErrors" and "// @filename: <name>", not // @errors',
                'directives.md:62:1: readme-typecheck reads only "// @errors: <codes>", "// @noErrors" and "// @filename: <name>", not // @filename',
            ],
        });
    });

    test('Fails a README with no TypeScript block', () => {
        expect(checkReadme({ packageRoot, readme: 'no-typescript.md' })).to.deep.equal({
            checked: 0,
            ignored: 0,
            problems: [
                'no-typescript.md: has no ts block to check, so its package needs no readme-typecheck',
            ],
        });
    });

    test('Fails a missing README', () => {
        expect(checkReadme({ packageRoot, readme: 'missing.md' })).to.deep.equal({
            checked: 0,
            ignored: 0,
            problems: ['missing.md: not found'],
        });
    });

    test('Fails a malformed twoslash comment', () => {
        expect(checkReadme({ packageRoot, readme: 'malformed.md' })).to.deep.equal({
            checked: 0,
            ignored: 0,
            problems: [
                'malformed.md:3: a twoslash comment opens with a line that is exactly "<!-- twoslash"',
            ],
        });
    });
});
