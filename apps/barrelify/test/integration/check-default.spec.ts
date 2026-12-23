import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { barrelify, BarrelifyCheckError, BarrelifyError } from 'barrelify';
import { beforeEach, suite, test } from 'mocha-chain';
import { barrel, createTmpDir, HEADER } from './lib/fixtures.js';

const execFileAsync = promisify(execFile);

// eslint-disable-next-line n/no-process-env -- What a child process needs to run, and to record its coverage
const { NODE_V8_COVERAGE, PATH } = process.env;
/**
 * An environment with none of the variables that say it is CI, whatever this test runs in.
 */
const withoutCi = { NODE_V8_COVERAGE, PATH };
const inCi = { ...withoutCi, CI: 'true' };
const written = barrel("export * from './a.js';");

suite('Whether to check', () => {
    const withStaleFile = beforeEach(async () => {
        const ctx = await createTmpDir();
        await ctx.writeFiles({ 'a.ts': '', 'index.ts': HEADER });
        return {
            ...ctx,
            // In a process of its own, as whether it is CI is read once, on import
            run: async (env: Readonly<Record<string, string | undefined>>, options: object) =>
                execFileAsync(
                    process.execPath,
                    [
                        '--input-type=module',
                        '--eval',
                        `import { barrelify } from 'barrelify';
                        await barrelify(${JSON.stringify({ ...options, cwd: ctx.tmpDir.path })});`,
                    ],
                    { cwd: import.meta.dirname, env }
                ),
        };
    });
    withStaleFile.afterEach(async ({ tmpDir }) => {
        await tmpDir.cleanup();
    });

    for (const [where, env] of [
        ['in CI', inCi],
        ['outside of CI', withoutCi],
    ] as const) {
        withStaleFile.test(
            `Checks by default ${where}, and says how to write`,
            async ({ read, run }) => {
                await expect(run(env, {})).to.be.rejectedWith(
                    /BarrelifyCheckError: Barrel files are out of date: [^\n]+index\.ts\. Pass `check: false` to write them\.\n/v
                );

                expect(await read('index.ts')).to.equal(HEADER);
            }
        );

        withStaleFile.test(`Writes with check: false ${where}`, async ({ read, run }) => {
            await run(env, { check: false });

            expect(await read('index.ts')).to.equal(written);
        });
    }

    withStaleFile.test('Checks in CI with unsafeCheckInCi', async ({ read, run }) => {
        await expect(run(inCi, { unsafeCheckInCi: true })).to.be.rejectedWith(
            'BarrelifyCheckError'
        );

        expect(await read('index.ts')).to.equal(HEADER);
    });

    withStaleFile.test('Writes outside of CI with unsafeCheckInCi', async ({ read, run }) => {
        await run(withoutCi, { unsafeCheckInCi: true });

        expect(await read('index.ts')).to.equal(written);
    });

    withStaleFile.test('Lists the files of a failed check', async ({ resolve, tmpDir }) => {
        const error: unknown = await expect(barrelify({ cwd: tmpDir.path })).to.be.rejectedWith(
            BarrelifyCheckError
        );

        expect(error).to.be.instanceOf(BarrelifyError);
        expect(error)
            .to.have.property('files')
            .that.deep.equals([resolve('index.ts')]);
    });

    withStaleFile.test('Says nothing of writing when the check was asked for', async ctx => {
        await expect(barrelify({ cwd: ctx.tmpDir.path, check: true })).to.be.rejectedWith(
            BarrelifyCheckError,
            /index\.ts$/v
        );
    });

    withStaleFile.test('Fails a dry run that is asked to check', async ctx => {
        await expect(
            barrelify({ cwd: ctx.tmpDir.path, dryRun: true, check: true })
        ).to.be.rejectedWith(BarrelifyCheckError);
    });

    for (const options of [
        { check: true, unsafeCheckInCi: true },
        { check: false, unsafeCheckInCi: true },
    ]) {
        test(`Refuses ${JSON.stringify(options)}`, async () => {
            await expect(barrelify(options)).to.be.rejectedWith(
                TypeError,
                '`unsafeCheckInCi` does not apply with `check`'
            );
        });
    }
});
