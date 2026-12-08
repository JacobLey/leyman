import { expect } from 'chai';
import { Linter } from 'eslint';
import { suite, test } from 'mocha';
import { packagePluginConfig } from '#internal/lib/package-plugins.js';
import { fakePlugin } from '#test/data/eslint/fake-plugin.js';

const lint = (config: Linter.Config): (string | null)[] => {
    const linter = new Linter();
    return linter.verify('const foo = 1;', [config], 'a.js').map(({ ruleId }) => ruleId);
};

suite('packagePluginConfig', () => {
    test('Turns on recommended rules under the namespace', () => {
        const config = packagePluginConfig(fakePlugin, ['**/*.js']);
        expect(lint(config)).to.deep.equal(['fake/no-foo']);
        expect(config.ignores).to.deep.equal([]);
    });

    test('Only applies to the given files', () => {
        expect(lint(packagePluginConfig(fakePlugin, ['**/*.ts']))).to.deep.equal([]);
    });

    test('Leaves out ignored files', () => {
        expect(lint(packagePluginConfig(fakePlugin, ['**/*.js'], ['a.js']))).to.deep.equal([]);
    });

    test('Requires a namespace', () => {
        expect(() =>
            packagePluginConfig({ ...fakePlugin, meta: { name: 'fake-plugin' } }, ['**/*.js'])
        ).to.throw(TypeError, 'fake-plugin');
    });

    test('Requires a namespace, without a name', () => {
        expect(() => packagePluginConfig({ rules: {} }, ['**/*.js']))
            .to.throw(TypeError)
            .with.property('message', 'ESLint plugin <unnamed> has no meta.namespace');
    });

    test('Requires a recommended config', () => {
        expect(() => packagePluginConfig({ ...fakePlugin, configs: {} }, ['**/*.js'])).to.throw(
            TypeError
        );
        expect(() => packagePluginConfig({ meta: fakePlugin.meta, rules: {} }, ['**/*.js']))
            .to.throw(TypeError)
            .with.property('message', 'ESLint plugin fake has no flat configs.recommended object');
    });

    test('Rejects an array recommended config', () => {
        expect(() =>
            packagePluginConfig({ ...fakePlugin, configs: { recommended: [] } }, ['**/*.js'])
        ).to.throw(TypeError);
    });

    test('Rejects a legacy recommended config', () => {
        expect(() =>
            packagePluginConfig(
                { ...fakePlugin, configs: { recommended: { extends: [], rules: {} } } },
                ['**/*.js']
            )
        ).to.throw(TypeError);
    });
});
