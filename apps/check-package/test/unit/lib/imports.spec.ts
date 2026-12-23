import type { TarballPackageJson } from '#internal/lib/tarball.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { importProblems } from '#internal/lib/imports.js';

/**
 * Checks a package of the given files, with `index.js` as its entry point.
 *
 * @param contents - its files, by path
 * @param packageJson - fields besides `name`
 * @returns the problems found
 */
const check = (
    contents: Readonly<Record<string, string>>,
    packageJson: Partial<TarballPackageJson> = {}
): string[] =>
    importProblems({
        files: ['package.json', ...Object.keys(contents)],
        packageJson: { name: 'pkg', ...packageJson },
        read: file => contents[file]!,
    });

const notInstalled = (name: string, places: string): string =>
    `imports: "${name}" isn't in "dependencies", "peerDependencies" or "optionalDependencies", but ${places} imports it.`;
const notPublished = (specifier: string, places: string): string =>
    `imports: "${specifier}" isn't published, but ${places} imports it.`;

suite('importProblems', () => {
    suite('Packages', () => {
        const everyImport = [
            "import a from 'a';",
            "import '@b/b/deep.js';",
            "export * from 'c';",
            "import('d');",
        ].join('\n');

        test('Accepts what is installed with the package', () => {
            expect(
                check(
                    { 'index.js': `${everyImport}\nimport 'pkg/other';\n` },
                    {
                        dependencies: { a: '1', '@b/b': '1' },
                        optionalDependencies: { c: '1' },
                        peerDependencies: { d: '1' },
                    }
                )
            ).to.deep.equal([]);
        });

        test('Reports each one that is not, where it is imported', () => {
            expect(
                check({
                    'index.js': `${everyImport}\nimport './b.js';\n`,
                    'b.js': "import 'a/b';\n",
                })
            ).to.deep.equal([
                notInstalled('@b/b', 'index.js:2'),
                notInstalled('a', 'b.js:1 (and 1 more)'),
                notInstalled('c', 'index.js:3'),
                notInstalled('d', 'index.js:4'),
            ]);
        });

        test('Accepts Node.js modules, URLs and the schemes of other runtimes', () => {
            expect(
                check({
                    'index.js': [
                        "import 'fs';",
                        "import 'fs/promises';",
                        "import 'node:sqlite';",
                        "import 'bun:sqlite';",
                        "import 'https://example.com/a.js';",
                        "import '/root.js';",
                    ].join('\n'),
                })
            ).to.deep.equal([]);
        });

        test('Leaves out a name that is not literal', () => {
            expect(
                check({ 'index.js': 'import(name);\nrequire(name);\nrequire();\nload("a");\n' })
            ).to.deep.equal([]);
        });
    });

    suite('Modules that may be missing', () => {
        test('Leaves out what is loaded in a try with a catch', () => {
            expect(
                check({
                    'index.js': [
                        "try { require('a'); } catch {}",
                        "try { load(() => import('b')); } catch {}",
                    ].join('\n'),
                })
            ).to.deep.equal([]);
        });

        test('Checks the catch and the finally, and a try without a catch', () => {
            expect(
                check({
                    'index.js': [
                        "try { require('a'); } catch { require('b'); } finally { require('c'); }",
                        "try { require('e'); } finally {}",
                    ].join('\n'),
                })
            ).to.deep.equal([
                notInstalled('b', 'index.js:1'),
                notInstalled('c', 'index.js:1'),
                notInstalled('e', 'index.js:2'),
            ]);
        });

        test('Leaves out a promise with its failure handled', () => {
            expect(
                check({
                    'index.js': [
                        "import('a').catch(() => null);",
                        "import('b').then(use, () => null);",
                        "import('c').then(use);",
                        "import('d').catch(() => import('e'));",
                    ].join('\n'),
                })
            ).to.deep.equal([notInstalled('c', 'index.js:3'), notInstalled('e', 'index.js:4')]);
        });
    });

    suite('require', () => {
        test('Is that of a module made with createRequire()', () => {
            const text = [
                "import { createRequire } from 'node:module';",
                'const require = createRequire(import.meta.url);',
                "require('a');",
            ].join('\n');

            expect(check({ 'index.js': text })).to.deep.equal([notInstalled('a', 'index.js:3')]);
        });

        test('Is not one of an ES module, or that a bundler passes', () => {
            expect(
                check({
                    'index.js': "import './b.js';\nif (isCommonJs) { require('a'); }\n",
                    'b.js': '({ 1: function (require, module) { require("a"); } });\n',
                })
            ).to.deep.equal([]);
        });
    });

    suite('Files', () => {
        test('Accepts what a bundler or require() finds', () => {
            expect(
                check({
                    'index.js': [
                        "import './exact.js';",
                        "import './implied';",
                        "import './directory';",
                        "import './directory/';",
                        "import './image.svg?raw';",
                        "import './data.json#fragment';",
                        "import '.';",
                        "import './encoded%20name.js';",
                    ].join('\n'),
                    'exact.js': '',
                    'implied.cjs': '',
                    'directory/index.js': '',
                    'image.svg': '',
                    'data.json': '',
                })
            ).to.deep.equal([]);
        });

        test('Reports a file that is not published', () => {
            expect(
                check({
                    'index.js': "import './lib/a.js';\n",
                    'lib/a.js':
                        "import './missing.js';\nimport '../../outside.js';\nimport '..';\n",
                })
            ).to.deep.equal([
                notPublished('../../outside.js', 'lib/a.js:2'),
                notPublished('./missing.js', 'lib/a.js:1'),
            ]);
        });

        test('Follows imports from every entry point, and no other file', () => {
            const text = "import 'a';\n";
            const files = {
                'bin.js': text,
                'browser.js': text,
                'condition.js': text,
                'deep/pattern.js': text,
                'main.js': text,
                'module.js': text,
                'test/index.js': text,
                'types.d.ts': text,
                'typings.d.ts': text,
                'versions.d.ts': text,
            };

            expect(
                check(files, {
                    bin: { command: 'bin.js' },
                    browser: { './main.js': './browser.js', fs: false },
                    exports: { '.': [{ node: './condition.js' }], './*': './deep/*.js' },
                    main: './main',
                    module: './module.js',
                    types: './types.d.ts',
                    typesVersions: { '*': { '*': ['./versions.d.ts'] } },
                    typings: './typings.d.ts',
                })
            ).to.deep.equal([notInstalled('a', 'bin.js:1 (and 8 more)')]);
        });
    });

    suite('imports of package.json', () => {
        const imports = {
            '#exact': './exact.js',
            '#dir/*': { browser: './missing/*.js', default: './dir/*.js' },
            '#dir/private/*': null,
            '#package': 'a',
            '#other': 'b',
        };

        test('Resolves them as Node.js does, under any condition', () => {
            expect(
                check(
                    {
                        'index.js': [
                            "import '#exact';",
                            "import '#dir/a';",
                            "import '#dir/missing';",
                            "import '#dir/private/a';",
                            "import '#package';",
                            "import '#other';",
                            "import '#unknown';",
                        ].join('\n'),
                        'exact.js': "import 'c';\n",
                        'dir/a.js': "import 'd';\n",
                        'dir/private/a.js': '',
                    },
                    { imports, dependencies: { a: '1' } }
                )
            ).to.deep.equal([
                notPublished('#dir/missing', 'index.js:3'),
                notPublished('#dir/private/a', 'index.js:4'),
                notPublished('#other', 'index.js:6'),
                notPublished('#unknown', 'index.js:7'),
                notInstalled('c', 'exact.js:1'),
                notInstalled('d', 'dir/a.js:1'),
            ]);
        });

        test('Leaves out those of a nested package.json', () => {
            expect(
                check({
                    'index.js': "import './nested/index.js';\nimport '#a';\n",
                    'nested/package.json': '{ "imports": { "#a": "./a.js" } }',
                    'nested/index.js': "import '#a';\n",
                })
            ).to.deep.equal([notPublished('#a', 'index.js:2')]);
        });
    });

    suite('Declarations', () => {
        const types = './index.d.ts';

        test('Reads every kind of reference', () => {
            expect(
                check(
                    {
                        'index.d.ts': [
                            '/// <reference types="a" />',
                            '/// <reference path="missing.d.ts" />',
                            '/// <reference path="./there.d.ts" />',
                            "import b = require('b');",
                            "export type C = import('c').C;",
                            'export type D = import(D).D;',
                            'import e = b.e;',
                        ].join('\n'),
                        'there.d.ts': '',
                    },
                    { types }
                )
            ).to.deep.equal([
                notPublished('./missing.d.ts', 'index.d.ts:2'),
                notInstalled('a', 'index.d.ts:1'),
                notInstalled('b', 'index.d.ts:4'),
                notInstalled('c', 'index.d.ts:5'),
            ]);
        });

        test('Accepts types that come from @types', () => {
            expect(
                check(
                    {
                        'index.d.ts': [
                            '/// <reference types="node" />',
                            "import 'a/deep';",
                            "import '@scope/b';",
                        ].join('\n'),
                    },
                    { types, dependencies: { '@types/a': '1', '@types/scope__b': '1' } }
                )
            ).to.deep.equal([]);
        });

        test('Needs the package itself for JavaScript', () => {
            expect(
                check({ 'index.js': "import 'a';\n" }, { dependencies: { '@types/a': '1' } })
            ).to.deep.equal([notInstalled('a', 'index.js:1')]);
        });

        test('Accepts a module a published declaration declares', () => {
            expect(
                check(
                    {
                        'index.d.ts':
                            "import 'virtual';\nimport 'assets/a.css';\nimport 'other';\n",
                        'ambient.d.ts': "declare module 'virtual' {}\ndeclare module '*.css';\n",
                    },
                    { types }
                )
            ).to.deep.equal([notInstalled('other', 'index.d.ts:3')]);
        });

        test('Finds the types beside the JavaScript', () => {
            const specifiers = ['./a.js', './b.mjs', './c.cjs', './d.jsx', './e.css', './f', './g'];

            expect(
                check(
                    {
                        'index.d.ts': [...specifiers, './source.js', './missing.js']
                            .map(specifier => `import '${specifier}';\n`)
                            .join(''),
                        'a.d.ts': '',
                        'b.d.mts': '',
                        'c.d.cts': '',
                        'd.d.ts': '',
                        'e.d.css.ts': '',
                        'f.d.ts': '',
                        'g/index.d.ts': '',
                        'source.ts': '',
                    },
                    { types }
                )
            ).to.deep.equal([notPublished('./missing.js', 'index.d.ts:9')]);
        });

        test('Follows the types of a JavaScript entry point', () => {
            expect(
                check({ 'index.js': '', 'index.d.ts': "import 'a';\n" }, { main: 'index.js' })
            ).to.deep.equal([notInstalled('a', 'index.d.ts:1')]);
        });
    });
});
