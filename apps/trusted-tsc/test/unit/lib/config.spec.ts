import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { readMapperConfig } from '#internal/lib/config.js';
import { TrustedTscError } from '#internal/lib/error.js';
import { createFixture } from '#test/lib/fixture.js';

suite('readMapperConfig', () => {
    const withFixture = beforeEach(createFixture);
    withFixture.afterEach(async ({ fixture }) => {
        await fixture.tmpDir.cleanup();
    });

    withFixture.test('reads the packages of the tsconfig own list', async ({ fixture }) => {
        await fixture.write({
            'tsconfig.json':
                '{ "extends": "./base.json", "contentMappers": [{ "package": "a" }, { "package": "b" }], /* comment */ }',
        });

        expect(await readMapperConfig(fixture.path('tsconfig.json'))).to.deep.equal({
            mayInherit: false,
            packages: ['a', 'b'],
        });
    });

    withFixture.test('may inherit a list only without its own', async ({ fixture }) => {
        for (const [tsconfig, mayInherit] of [
            [{}, false],
            ['null', false],
            [{ extends: './base.json' }, true],
            [{ extends: './base.json', contentMappers: [] }, false],
            [{ extends: './base.json', contentMappers: null }, false],
        ] as const) {
            await fixture.write({ 'tsconfig.json': tsconfig });

            expect(await readMapperConfig(fixture.path('tsconfig.json'))).to.deep.equal({
                mayInherit,
                packages: [],
            });
        }
    });

    withFixture.test('refuses a malformed contentMappers', async ({ fixture }) => {
        await fixture.write({ 'tsconfig.json': { contentMappers: {} } });
        await expect(readMapperConfig(fixture.path('tsconfig.json'))).to.be.rejectedWith(
            TrustedTscError,
            `contentMappers in ${fixture.path('tsconfig.json')} must be an array.`
        );

        for (const entry of [null, { extensions: ['.x'] }]) {
            await fixture.write({ 'tsconfig.json': { contentMappers: [entry] } });
            await expect(readMapperConfig(fixture.path('tsconfig.json'))).to.be.rejectedWith(
                TrustedTscError,
                `Each of contentMappers in ${fixture.path('tsconfig.json')} needs a package.`
            );
        }
    });

    withFixture.test('fails for a tsconfig it cannot read', async ({ fixture }) => {
        await fixture.write({ 'tsconfig.json': '{ "a": ' });

        await expect(readMapperConfig(fixture.path('tsconfig.json'))).to.be.rejectedWith(
            TrustedTscError,
            `Can't read ${fixture.path('tsconfig.json')}: `
        );
        await expect(readMapperConfig(fixture.path('missing.json'))).to.be.rejectedWith(
            TrustedTscError,
            `Can't read ${fixture.path('missing.json')}: ENOENT`
        );
    });
});
