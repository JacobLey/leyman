import type { Context } from 'mocha';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { afterEach, beforeEach, suite } from 'mocha-chain';
import targetsExecutor from '#internal/executors/targets.js';

suite('targets executor', () => {
    const withWorkspace = beforeEach(async function (this: Context) {
        this.timeout(5000);
        const root = await mkdtemp(Path.join(Os.tmpdir(), 'nx-plugin-executor-'));
        await mkdir(Path.join(root, 'tools/main'), { recursive: true });
        await mkdir(Path.join(root, 'packages/a'), { recursive: true });
        await writeFile(Path.join(root, 'nx.json'), '{}');
        await writeFile(
            Path.join(root, 'tools/main/nx-plugin.json'),
            JSON.stringify({ targets: { biome: { name: 'format' } } })
        );
        await writeFile(Path.join(root, 'packages/a/project.json'), JSON.stringify({ name: 'a' }));
        const context = {
            root,
            projectsConfigurations: { version: 2, projects: { a: { root: 'packages/a' } } },
        };
        return { root, context };
    });
    withWorkspace.afterEach(async ({ root }) => {
        await rm(root, { recursive: true, force: true });
    });

    withWorkspace.test('Writes the targets from the options file', async ({ root, context }) => {
        expect(
            await targetsExecutor({ config: 'tools/main/nx-plugin.json', check: false }, context)
        ).to.deep.equal({ success: true });

        const projectJson = JSON.parse(
            await readFile(Path.join(root, 'packages/a/project.json'), 'utf8')
        ) as unknown;
        expect(projectJson).to.deep.equal({ name: 'a', targets: { format: {} } });
    });

    suite('Whether to check', () => {
        const config = 'tools/main/nx-plugin.json';
        const outsideOfCi = [
            ['when CI is unset', undefined],
            ['when CI is false', 'false'],
            ['when CI is 0', '0'],
            ['when CI is empty', ''],
        ] as const;
        // eslint-disable-next-line n/no-process-env -- What says it is CI
        const original = process.env.CI;
        const setCi = (ci: string | undefined): void => {
            if (ci === undefined) {
                // eslint-disable-next-line n/no-process-env -- What says it is CI
                delete process.env.CI;
            } else {
                // eslint-disable-next-line n/no-process-env -- What says it is CI
                process.env.CI = ci;
            }
        };
        afterEach(() => {
            setCi(original);
        });
        const withStaleProject = withWorkspace.beforeEach(({ root, context }) => {
            const path = Path.join(root, 'packages/a/project.json');
            return {
                run: async (options: { check?: boolean; unsafeCheckInCi?: boolean }) =>
                    targetsExecutor({ config, ...options }, context),
                hasWritten: async () => {
                    const projectJson = await readFile(path, 'utf8');
                    return projectJson.includes('format');
                },
            };
        });

        for (const [where, ci] of [['when CI is true', 'true'], ...outsideOfCi] as const) {
            for (const options of [{}, { check: true }, { unsafeCheckInCi: false }]) {
                withStaleProject.test(
                    `Checks with ${JSON.stringify(options)} ${where}`,
                    async ({ run, hasWritten }) => {
                        setCi(ci);

                        await expect(run(options)).to.be.rejectedWith(
                            /^Not up to date with @leyman\/nx-plugin:\n[\s\S]+\nTo update them, run its targets executor with --no-check/v
                        );

                        expect(await hasWritten()).to.equal(false);
                    }
                );
            }

            withStaleProject.test(
                `Writes with check: false ${where}`,
                async ({ run, hasWritten }) => {
                    setCi(ci);

                    await run({ check: false });

                    expect(await hasWritten()).to.equal(true);
                }
            );
        }

        withStaleProject.test('Checks in CI with unsafeCheckInCi', async ({ run, hasWritten }) => {
            setCi('true');

            await expect(run({ unsafeCheckInCi: true })).to.be.rejectedWith('Not up to date');

            expect(await hasWritten()).to.equal(false);
        });

        for (const [where, ci] of outsideOfCi) {
            withStaleProject.test(
                `Writes with unsafeCheckInCi ${where}`,
                async ({ run, hasWritten }) => {
                    setCi(ci);

                    await run({ unsafeCheckInCi: true });

                    expect(await hasWritten()).to.equal(true);
                }
            );
        }

        for (const check of ['true', 'false']) {
            withStaleProject.test(
                `Refuses unsafeCheckInCi with check: ${check}`,
                async ({ run, hasWritten }) => {
                    await expect(
                        run({ check: check === 'true', unsafeCheckInCi: true })
                    ).to.be.rejectedWith(
                        TypeError,
                        '`unsafeCheckInCi` does not apply with `check`'
                    );

                    expect(await hasWritten()).to.equal(false);
                }
            );
        }
    });
});
