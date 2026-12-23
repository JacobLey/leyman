import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { readArgs } from '#internal/lib/args.js';
import { TrustedTscError } from '#internal/lib/error.js';
import { createFixture } from '#test/lib/fixture.js';

suite('readArgs', () => {
    const withProject = beforeEach(createFixture).beforeEach(async ({ fixture }) => {
        await fixture.write({ 'tsconfig.json': {}, 'test/tsconfig.json': {}, 'other.json': {} });
        await fixture.link('test', 'linked');
    });
    withProject.afterEach(async ({ fixture }) => {
        await fixture.tmpDir.cleanup();
    });

    withProject.test('takes the project out of the arguments', async ({ fixture }) => {
        for (const [args, configFile, rest] of [
            [['--noEmit'], 'tsconfig.json', ['--noEmit']],
            [['-p', 'test', '--noEmit'], 'test/tsconfig.json', ['--noEmit']],
            [['--noEmit', '--project', 'other.json'], 'other.json', ['--noEmit']],
            // As tsc reads them
            [['-project', 'other.json'], 'other.json', []],
            [['--P', 'other.json'], 'other.json', []],
            [['-p', 'linked'], 'test/tsconfig.json', []],
        ] as const) {
            expect(await readArgs(args, fixture.tmpDir.path)).to.deep.equal({
                configFile: fixture.path(configFile),
                isWatch: false,
                rest,
            });
        }
    });

    withProject.test('says whether tsc would watch', async ({ fixture }) => {
        for (const watch of ['-w', '--watch', '-Watch']) {
            const { isWatch } = await readArgs([watch, '--noEmit'], fixture.tmpDir.path);
            expect(isWatch).to.equal(true);
        }
    });

    withProject.test('refuses arguments tsc could read another way', async ({ fixture }) => {
        for (const [args, message] of [
            [['@args.txt'], '@args.txt is a file of more arguments'],
            [['--runexternalcode'], 'not --runExternalCode.'],
            [['-runExternalCode'], 'not --runExternalCode.'],
            [['--runExternalCode=true'], 'not --runExternalCode.'],
            [['-b'], "--build isn't supported"],
            [['--Build'], "--build isn't supported"],
            [['-build'], "--build isn't supported"],
            [['-p'], '-p needs a path.'],
            [['-p', ''], '-p needs a path.'],
            [['-p', 'null'], '-p needs a path.'],
            [['--project=test'], '--project=test needs a path.'],
            [['-p', 'test', '--project', 'other.json'], 'Pass one project: -p is there twice.'],
            [['-p', 'missing'], `There is no tsconfig at ${fixture.path('missing')}.`],
        ] as const) {
            await expect(readArgs(args, fixture.tmpDir.path)).to.be.rejectedWith(
                TrustedTscError,
                message
            );
        }
    });
});
