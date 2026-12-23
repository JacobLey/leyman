import { dedent } from 'ts-dedent';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { generateBarrelFile, parseBarrel } from '#internal/lib/barrel.js';

suite('barrel', () => {
    suite('parseBarrel', () => {
        /**
         * Build a barrel, whatever is below its marker.
         *
         * @param lines - from the third line on
         * @returns barrel content
         */
        const below = (...lines: readonly string[]): string =>
            ['// AUTO-BARREL', '', ...lines, ''].join('\n');

        test('Reads type-only exports by output name', () => {
            expect(
                parseBarrel(
                    below(
                        "export type * from './bar.mjs';",
                        "export type * from './baz.cjs';",
                        "export type * from './foo.js';",
                        "export type * from './source.ts';",
                        "export type * from './module.mts';",
                        "export type * from './sub/index.js';",
                        "export * from './ignore.js';"
                    )
                )
            ).to.deep.equal({
                types: new Set([
                    'bar.mjs',
                    'baz.cjs',
                    'foo.js',
                    'source.js',
                    'module.mjs',
                    'sub/index.js',
                ]),
                unknownLines: [],
            });
        });

        test('Reads the style of any formatter', () => {
            expect(
                parseBarrel(
                    below(
                        'export type * from "./double.js";',
                        "export type * from './bare.js'",
                        'export type * from "./both.js"',
                        '  export type * from "./indented.js"  ',
                        String.raw`export type * from './it\'s.js';`,
                        `export type * from "./it's too.js";`,
                        String.raw`export type * from "./\"quoted\".js";`
                    ).replaceAll('\n', '\r\n')
                )
            ).to.deep.equal({
                types: new Set([
                    'double.js',
                    'bare.js',
                    'both.js',
                    'indented.js',
                    "it's.js",
                    "it's too.js",
                    '"quoted".js',
                ]),
                unknownLines: [],
            });
        });

        // Declaration files were exported once, and quotes in names weren't escaped
        for (const line of [
            "export * from './globals.d.js';",
            "export * from './it's.js';",
            "export type * from './it's.js';",
            "export * from './with space.mjs';",
            "export * from './.hidden.cjs';",
        ]) {
            test(`Accepts ${line}`, () => {
                expect(parseBarrel(below(line)).unknownLines).to.deep.equal([]);
            });
        }

        for (const line of [
            'export const version = 1;',
            "export { default as Foo } from './b.js';",
            "export * as foo from './foo.js';",
            "import './side-effect.js';",
            "export * from 'package';",
            "export * from '../parent.js';",
            "export * from './lib/foo.js';",
            "export * from './lib/deep/index.js';",
            "export * from './foo';",
            "export type * from './Button.tsx';",
            'export * from \'./mixed.js";',
            "export * from './a.js'; export * from './b.js';",
            "export * from './a.js'; // Why",
            '// A comment',
            '<<<<<<< HEAD',
        ]) {
            test(`Doesn't know ${line}`, () => {
                expect(parseBarrel(below("export * from './a.js';", line))).to.deep.equal({
                    types: new Set(),
                    unknownLines: [{ line: 4, text: line }],
                });
            });
        }
    });

    suite('generateBarrelFile', () => {
        test('empty file', () => {
            expect(
                generateBarrelFile({
                    files: ['foo.ts', 'bar.mts', 'baz.cts'],
                    types: new Set(),
                })
            ).to.equal(
                dedent`
                    // AUTO-BARREL

                    export * from './bar.mjs';
                    export * from './baz.cjs';
                    export * from './foo.js';

                `
            );
        });

        test('Sorts by code unit', () => {
            expect(
                generateBarrelFile({
                    files: ['alpha.ts', 'a_b.ts', 'Zeta.ts', 'a-b.ts'],
                    types: new Set(),
                })
            ).to.equal(
                dedent`
                    // AUTO-BARREL

                    export * from './Zeta.js';
                    export * from './a-b.js';
                    export * from './a_b.js';
                    export * from './alpha.js';

                `
            );
        });

        test('subdirectories', () => {
            expect(
                generateBarrelFile({
                    files: ['foo.ts', 'sub/index.ts', 'cjs/index.cts'],
                    types: new Set(['sub/index.js']),
                    subdirectories: true,
                })
            ).to.equal(
                dedent`
                    // AUTO-BARREL subdirectories

                    export * from './cjs/index.cjs';
                    export * from './foo.js';
                    export type * from './sub/index.js';

                `
            );
        });

        test('tsx files', () => {
            expect(
                generateBarrelFile({
                    files: ['Button.tsx', 'Button.ts', 'card.tsx'],
                    types: new Set(['card.js']),
                })
            ).to.equal(
                dedent`
                    // AUTO-BARREL

                    export * from './Button.js';
                    export type * from './card.js';

                `
            );
        });

        test('Files declared with types', () => {
            expect(
                generateBarrelFile({
                    files: ['foo.ts', 'bar.mts', 'baz.cts'],
                    types: new Set(['foo.js', 'ignore.js', 'baz.cjs']),
                })
            ).to.equal(
                dedent`
                    // AUTO-BARREL

                    export * from './bar.mjs';
                    export type * from './baz.cjs';
                    export type * from './foo.js';

                `
            );
        });
    });
});
