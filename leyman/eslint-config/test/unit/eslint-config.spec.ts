import type { Linter, Rule } from 'eslint';
import type { Context, Suite } from 'mocha';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from 'chai';
import { ESLint } from 'eslint';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import { after, before, suite, test } from 'mocha';
import configGenerator, { nonDeprecatedRules } from '#internal/eslint-config.js';
import { duplicateRules, untypedTwins } from '#internal/lib/duplicate-rules.js';
import { importPlugin } from '#internal/lib/plugins.js';
import { fakePlugin } from '#test/data/eslint/fake-plugin.js';

const globalsOf = async (options: { node?: boolean }) => {
    const config = await configGenerator({
        configUrl: import.meta.url,
        packageJson: { name: 'fake', version: '1.0.0' },
        ...options,
    });
    const [source, tests] = config
        .map(block => block.languageOptions?.globals)
        .filter(globals => globals !== undefined);
    return { source, tests };
};

suite('configGenerator globals', function (this: Suite) {
    // The first config built collects every plugin's rules, which on a loaded CI runner under c8 outlasts a test's timeout
    this.timeout(10_000);
    before(async () => {
        await globalsOf({});
    });

    test('Only defines globals shared with browsers by default', async () => {
        const { source } = await globalsOf({});
        expect(source).to.include.keys('console', 'fetch', 'setTimeout', 'URL');
        expect(source).to.not.have.any.keys('Buffer', 'process', 'setImmediate');
    });

    test('Defines Node.js globals for a Node.js package', async () => {
        const { source } = await globalsOf({ node: true });
        expect(source).to.include.keys('Buffer', 'fetch', 'process');
    });

    test('Always defines Node.js globals in tests', async () => {
        const { tests } = await globalsOf({});
        expect(tests).to.include.keys('Buffer', 'process', 'setImmediate');
    });
});

const configOf = async (packageJson: object) =>
    configGenerator({
        configUrl: import.meta.url,
        packageJson: { name: 'fake', version: '1.0.0', ...packageJson },
    });

const reactVersionOf = async (packageJson: object) => {
    const config = await configOf(packageJson);
    return config
        .map(block => (block.settings?.react as { version?: string } | undefined)?.version)
        .find(version => version !== undefined);
};

const reactPluginsOf = async (packageJson: object) => {
    const config = await configOf(packageJson);
    return config.flatMap(block =>
        Object.keys(block.plugins ?? {}).filter(name =>
            ['jsx-a11y', 'react', 'react-hooks'].includes(name)
        )
    );
};

suite('configGenerator React', () => {
    // The first React config imports the React plugins, about a thousand modules, which on a loaded CI runner under c8
    // outlasts a test's timeout. Only this load gets the longer timeout, so the tests still hold the config to it
    // eslint-disable-next-line sonarjs/no-mixed-completion-style -- `this: Context` is a type annotation, not a done callback, and no-invalid-this needs it
    before(async function (this: Context) {
        this.timeout(10_000);
        await configOf({ dependencies: { react: '^19' } });
    });

    test('Detects the installed React when the package depends on it', async () => {
        expect(await reactVersionOf({ peerDependencies: { react: '^19' } })).to.equal('detect');
    });

    test('Detects the installed React when only tests depend on it', async () => {
        expect(await reactVersionOf({ devDependencies: { react: '^19' } })).to.equal('detect');
    });

    test('Skips detection without React', async () => {
        expect(await reactVersionOf({ dependencies: { chai: '^6' } })).to.equal('999.999.999');
    });

    test('Adds the React plugins when the package depends on React', async () => {
        expect(await reactPluginsOf({ dependencies: { react: '^19' } })).to.have.members([
            'jsx-a11y',
            'react',
            'react-hooks',
        ]);
    });

    test('Leaves out the React plugins without React', async () => {
        expect(await reactPluginsOf({ dependencies: { chai: '^6' } })).to.deep.equal([]);
    });
});

suite('nonDeprecatedRules', () => {
    const rule = { create: () => ({}) };

    test('Turns on each rule, except deprecated, and non-JavaScript ones', () => {
        expect(
            nonDeprecatedRules('plugin', {
                rules: {
                    kept: rule,
                    deprecated: { ...rule, meta: { deprecated: true } },
                    css: { ...rule, meta: { languages: ['css/css'] } },
                    any: { ...rule, meta: { languages: ['*'] } },
                    js: { ...rule, meta: { languages: ['css/css', 'js/js'] } },
                    legacy: Object.assign(() => ({}), rule),
                },
            })
        ).to.deep.equal({ 'plugin/kept': 'error', 'plugin/any': 'error', 'plugin/js': 'error' });
    });
});

suite('configGenerator import resolution', () => {
    test('Resolves TypeScript sources imported by their JavaScript name', async () => {
        const directory = await mkdtemp(Path.join(tmpdir(), 'eslint-config-'));
        await Promise.all([
            writeFile(
                Path.join(directory, 'a.ts'),
                "import { b } from './b.js';\nexport const a = b;\n"
            ),
            writeFile(
                Path.join(directory, 'b.ts'),
                "import { a } from './a.js';\nexport const b = () => a;\n"
            ),
        ]);
        const config = await configOf({});
        // The generated config's own parser, settings and options, with only the rule that needs resolving
        const { parser } = config.find(block => block.languageOptions?.parser !== undefined)
            ?.languageOptions as { parser: Linter.Parser };
        const noCycle = config.findLast(block => block.rules?.['import-x/no-cycle'] !== undefined)
            ?.rules?.['import-x/no-cycle'];
        const eslint = new ESLint({
            cwd: directory,
            overrideConfigFile: true,
            overrideConfig: {
                files: ['**/*.ts'],
                languageOptions: { parser },
                plugins: { 'import-x': importPlugin },
                settings: Object.assign({}, ...config.map(block => block.settings)) as Record<
                    string,
                    unknown
                >,
                rules: { 'import-x/no-cycle': noCycle },
            },
        });
        const results = await eslint.lintFiles(['a.ts']);
        await rm(directory, { recursive: true });
        expect(
            results.flatMap(result => result.messages.map(message => message.ruleId))
        ).to.deep.equal(['import-x/no-cycle']);
    });
});

/**
 * Writes `files` to a new package directory, with the generated config for it.
 *
 * @param files - Contents, by path in the package
 * @param packageJson - Extra `package.json` fields
 * @param plugins - Plugins for the config to turn on
 * @returns ESLint for the package, and a function removing it
 */
const packageEslint = async (
    files: Readonly<Record<string, string>>,
    packageJson: object = {},
    plugins: readonly ESLint.Plugin[] = []
) => {
    const directory = await mkdtemp(Path.join(tmpdir(), 'eslint-config-'));
    for (const [file, contents] of Object.entries(files)) {
        await mkdir(Path.dirname(Path.join(directory, file)), { recursive: true });
        await writeFile(Path.join(directory, file), contents);
    }
    const config = await configGenerator({
        configUrl: pathToFileURL(Path.join(directory, 'eslint.config.js')).href,
        packageJson: { name: 'fake', version: '1.0.0', ...packageJson },
        plugins,
    });
    const eslint = new ESLint({ cwd: directory, overrideConfigFile: true, overrideConfig: config });
    return {
        // Each rule as ESLint resolves it: `[severity, ...options]`, with the rule's defaults filled in
        rulesFor: async (file: string) => (await eslint.calculateConfigForFile(file))!.rules!,
        reported: async (file: string) => {
            const [result] = await eslint.lintFiles([file]);
            return result!.messages.map(message => message.ruleId);
        },
        lint: async (file: string) => {
            const [result] = await eslint.lintFiles([file]);
            return result!;
        },
        remove: async () => rm(directory, { recursive: true }),
    };
};

// Each builds its own config: StrykerJS counts what a suite's `before` hook runs toward the test before it
suite('configGenerator options', function (this: Suite) {
    this.timeout(10_000);

    test('Rejects an invalid package.json', async () => {
        const [result] = await Promise.allSettled([
            configGenerator({ configUrl: import.meta.url, packageJson: { version: '1.0.0' } }),
        ]);
        expect(result)
            .to.have.nested.property('reason.message')
            .that.includes('Not a valid package.json file');
    });

    test('Turns on the plugins given, outside tests', async () => {
        const eslint = await packageEslint({}, {}, [fakePlugin]);
        const [source, tests] = await Promise.all(
            ['src/a.ts', 'test/a.spec.ts'].map(async file => eslint.rulesFor(file))
        );
        await eslint.remove();
        expect(source!['fake/no-foo']?.[0]).to.equal(2);
        expect(tests).to.not.have.property('fake/no-foo');
    });

    test('Gives a core rule the setting of the type-aware rule replacing it under another name', async () => {
        const eslint = await packageEslint({});
        const [js, ts] = await Promise.all(
            ['src/a.js', 'src/a.ts'].map(async file => eslint.rulesFor(file))
        );
        await eslint.remove();
        expect(js!['@typescript-eslint/only-throw-error']?.[0]).to.equal(0);
        expect(js!['no-throw-literal']?.[0]).to.equal(2);
        expect(ts!['no-throw-literal']?.[0]).to.equal(0);
    });
});

suite('configGenerator per file', function (this: Suite) {
    this.timeout(30_000);

    let eslint: Awaited<ReturnType<typeof packageEslint>>;
    before(async () => {
        eslint = await packageEslint(
            {
                // Set, since only TypeScript 6 turns it on by default, and with it off the type-aware rules
                // report the fixtures that test other rules
                'tsconfig.json': JSON.stringify({
                    compilerOptions: { strict: true },
                    include: ['src'],
                }),
                'src/a.ts': 'export const a = 1;\n',
                'src/b.js':
                    '/**\n * An example function.\n *\n * @returns the number one\n */\nexport const b = () => 1;\n',
                'src/e.tsx': 'export const e = <br />;\n',
                'src/c.cjs':
                    "'use strict';\n\nconst path = require('node:path');\n\nmodule.exports = path.sep;\n",
                'src/d.js':
                    '// biome-ignore lint/suspicious/noDebugger: example\n// biome-ignore-all format: example\nexport const d = 1;\n',
                'src/g.js':
                    '// fork-manifest:when ci\nexport const g = 1;\n// fork-manifest:end\n// fork-manifest:repo-only\nexport const h = 2;\n// fork-manifest:end\n',
                'src/k.js':
                    '/* c8 ignore next -- example */\nexport const k = () => 1;\n/* c8 ignore start */\nexport const l = 2;\n/* c8 ignore stop */\n',
                'src/h.js':
                    "import { readFileSync } from 'node:fs';\n\n/**\n * Reads a file.\n *\n * @param file - its path\n * @returns its text\n */\nexport const read = file => readFileSync(file, 'utf8');\n",
                'src/i.ts':
                    "import { default as fs } from 'node:fs';\n\nexport const i = (value: string, list: number[]): void => {\n    value.match(/a/v);\n    /^a/v.test(value);\n    list.sort();\n    delete list[0];\n    {\n        var scoped = fs;\n    }\n    scoped.readFileSync(value);\n};\n",
                'src/j.ts':
                    '// eslint-disable-next-line no-var -- Nothing to disable\nexport const j = 1;\n',
                'src/f.ts':
                    "/*\n * Block\n * comment\n */\n//Unspaced\nexport type F = '' | 0;\nexport type G = { b: 1 } & { a: 1 };\n",
            },
            { dependencies: { react: '^19' } }
        );
    });
    after(async () => {
        await eslint.remove();
    });

    test('Gives core rules the setting of the type-aware rules replacing them in JavaScript', async () => {
        const rules = await eslint.rulesFor('src/b.js');
        expect(rules['@typescript-eslint/require-await']?.[0]).to.equal(0);
        expect(rules['require-await']?.[0]).to.equal(0);
        expect(rules['prefer-destructuring']).to.deep.include.members([
            2,
            { AssignmentExpression: { array: false, object: true } },
        ]);
        expect(rules['consistent-return']?.[0]).to.equal(2);
    });

    test('Keeps the replaced core rules off in TypeScript', async () => {
        const rules = await eslint.rulesFor('src/a.ts');
        expect(rules['prefer-destructuring']?.[0]).to.equal(0);
        expect(rules['consistent-return']?.[0]).to.equal(0);
    });

    test('Turns off types and accessibility in JavaScript', async () => {
        const rules = await eslint.rulesFor('src/b.js');
        expect(rules['@typescript-eslint/explicit-function-return-type']?.[0]).to.equal(0);
        expect(rules['@typescript-eslint/explicit-module-boundary-types']?.[0]).to.equal(0);
        expect(rules['@typescript-eslint/explicit-member-accessibility']?.[0]).to.equal(0);
    });

    test('Lints JavaScript outside the package root and tsconfig.json', async () => {
        expect(await eslint.reported('src/b.js')).to.deep.equal([]);
    });

    test('Lints a sync call in JavaScript, which eslint-plugin-n needs types to report', async () => {
        expect(await eslint.reported('src/h.js')).to.deep.equal([]);
        const rules = await eslint.rulesFor('src/a.ts');
        expect(rules['n/no-sync']?.[0]).to.equal(2);
    });

    test('Turns off each rule whose problems another reports, and keeps that one on', async () => {
        const rules = await eslint.rulesFor('src/a.ts');
        expect(Object.keys(duplicateRules).filter(rule => rules[rule]?.[0] !== 0)).to.deep.equal(
            []
        );
        expect(
            Object.values(duplicateRules)
                .flat()
                .filter(rule => rules[rule]?.[0] !== 2)
        ).to.deep.equal([]);
    });

    test('Reports each problem once', async () => {
        const reported = await eslint.reported('src/i.ts');
        const overlapping =
            /array-delete|block-scoped-var|named-default|regexp-exec|sort-compare|starts-ends-with/v;
        expect(reported.filter(rule => overlapping.test(rule!))).to.have.members([
            '@typescript-eslint/no-array-delete',
            '@typescript-eslint/prefer-regexp-exec',
            '@typescript-eslint/prefer-string-starts-ends-with',
            'block-scoped-var',
            'unicorn/no-named-default',
            'unicorn/require-array-sort-compare',
        ]);
    });

    test('Fails on a disable comment that disables nothing', async () => {
        const { errorCount, messages } = await eslint.lint('src/j.ts');
        expect(messages.map(({ message }) => message)).to.deep.equal([
            "Unused eslint-disable directive (no problems were reported from 'no-var').",
        ]);
        expect(errorCount).to.equal(1);
    });

    test('Turns on a type-aware rule in TypeScript, and the rule needing no types in its place in JavaScript', async () => {
        const [ts, js] = await Promise.all(
            ['src/a.ts', 'src/b.js'].map(async file => eslint.rulesFor(file))
        );
        const untyped = Object.keys(untypedTwins);
        const typed = Object.values(untypedTwins);
        expect(typed.filter(rule => ts![rule]?.[0] !== 2)).to.deep.equal([]);
        expect(untyped.filter(rule => ts![rule]?.[0] !== 0)).to.deep.equal([]);
        expect(untyped.filter(rule => js![rule]?.[0] !== 2)).to.deep.equal([]);
        expect(typed.filter(rule => js![rule]?.[0] !== 0)).to.deep.equal([]);
    });

    test('Disallows branches in tests, and only there', async () => {
        const [source, tests] = await Promise.all(
            ['src/a.ts', 'test/a.spec.ts'].map(async file => eslint.rulesFor(file))
        );
        expect(source).to.not.have.property('leyman/no-conditional-in-test');
        expect(tests!['leyman/no-conditional-in-test']?.[0]).to.equal(2);
    });

    test('Allows require in CommonJS', async () => {
        expect(await eslint.reported('src/c.cjs')).to.deep.equal([]);
    });

    test('Turns off the React rules in JavaScript', async () => {
        const [js, ts, tsx] = await Promise.all(
            ['src/b.js', 'src/a.ts', 'src/e.tsx'].map(async file => eslint.rulesFor(file))
        );
        expect(js!['react/jsx-key']?.[0]).to.equal(0);
        expect(ts!['react/jsx-key']?.[0]).to.equal(0);
        expect(tsx!['react/jsx-key']?.[0]).to.equal(2);
    });

    test('Keeps on the rules eslint-config-prettier turns off that Biome does not fight', async () => {
        const rules = await eslint.rulesFor('src/a.ts');
        expect(rules.curly).to.deep.equal([2, 'all']);
        expect(rules['no-unexpected-multiline']?.[0]).to.equal(2);
        expect(rules['unicorn/template-indent']?.[0]).to.equal(2);
        expect(rules['unicorn/template-indent']?.[1]).to.include({ indent: 4 });
        expect(rules['unicorn/number-literal-case']?.[0]).to.equal(0);
    });

    test('Gives eslint-plugin-n the same Node.js floor', async () => {
        const config = await configOf({});
        expect(
            config.map(block => block.settings?.n).find(settings => settings !== undefined)
        ).to.deep.equal({ version: `>=${process.versions.node}` });
    });

    test("Doesn't capitalize Biome suppressions", async () => {
        expect(await eslint.reported('src/d.js')).to.deep.equal([]);
    });

    test("Doesn't capitalize c8 coverage hints", async () => {
        expect(await eslint.reported('src/k.js')).to.deep.equal([]);
    });

    test('Leaves fork manifest region markers as written', async () => {
        expect(await eslint.reported('src/g.js')).to.deep.equal([]);
    });

    test('Checks comments with ESLint Stylistic, and type constituents with Perfectionist', async () => {
        expect(await eslint.reported('src/f.ts')).to.deep.equal([
            '@stylistic/multiline-comment-style',
            '@stylistic/spaced-comment',
            'perfectionist/sort-union-types',
            'perfectionist/sort-intersection-types',
        ]);
    });

    test('Turns on no deprecated rule', async () => {
        const config = await configOf({ dependencies: { react: '^19' } });
        const plugins = Object.assign({}, ...config.map(block => block.plugins)) as Record<
            string,
            ESLint.Plugin
        >;
        const [ts, tsx, js] = await Promise.all(
            ['src/a.ts', 'src/e.tsx', 'src/b.js'].map(async file => eslint.rulesFor(file))
        );
        const deprecated = Object.entries({ ...ts, ...tsx, ...js })
            .filter(([, [severity]]) => severity !== 0)
            .map(([name]) => name)
            .filter(name => {
                const slash = name.lastIndexOf('/');
                const rule =
                    slash === -1
                        ? // eslint-disable-next-line @typescript-eslint/no-deprecated -- The only export of the core rules' metadata
                          builtinRules.get(name)
                        : plugins[name.slice(0, slash)]?.rules?.[name.slice(slash + 1)];
                return Boolean((rule as Rule.RuleModule | undefined)?.meta?.deprecated);
            });
        expect(deprecated).to.deep.equal([]);
    });
});
