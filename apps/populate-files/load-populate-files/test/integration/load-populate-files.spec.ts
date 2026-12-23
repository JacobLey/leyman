import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { loadAndPopulateFiles, LoadPopulateFilesError } from 'load-populate-files';
import { suite, test } from 'mocha-chain';
import { PopulateFilesCheckError } from 'populate-files';

const execFileAsync = promisify(execFile);
// eslint-disable-next-line n/no-process-env -- What a child process needs to run, and to record its coverage
const { NODE_V8_COVERAGE, PATH } = process.env;
/**
 * An environment with none of the variables that say it is CI, whatever this test runs in.
 */
const withoutCi = { NODE_V8_COVERAGE, PATH };

suite('loadAndPopulateFiles', () => {
    test('success', async () => {
        const result = await loadAndPopulateFiles(
            {
                filePath: './data/in-sync.js',
            },
            {
                check: true,
                cwd: './dist-test',
            }
        );

        expect(result).to.deep.equal([
            {
                filePath: Path.join(import.meta.dirname, '../../test/data/in-sync.json'),
                updated: false,
            },
        ]);
    });

    test('ci', async () => {
        const thrown: unknown = await expect(
            loadAndPopulateFiles(
                {
                    filePath: './dist-test/data/out-of-sync.js',
                },
                {
                    check: true,
                }
            )
        ).to.be.rejectedWith(Error);
        expect(thrown)
            .to.have.property('message')
            .that.includes(
                `File ${Path.join(import.meta.dirname, '../../test/data/out-of-sync.txt')} not up to date. Reason: content-changed`
            );
    });

    test('Checks by default, and says how to write', async () => {
        await expect(loadAndPopulateFiles({ filePath: './dist-test/data/out-of-sync.js' }))
            .to.be.rejectedWith(PopulateFilesCheckError)
            .and.eventually.have.property('message')
            .that.matches(/\. Pass `check: false` to write the changes\.$/v);
    });

    test('Refuses unsafeCheckInCi with check', async () => {
        await expect(
            loadAndPopulateFiles(
                { filePath: './dist-test/data/out-of-sync.js' },
                { check: true, unsafeCheckInCi: true }
            )
        ).to.be.rejectedWith(TypeError, '`unsafeCheckInCi` does not apply with `check`');
    });

    for (const [where, env, content] of [
        ['Checks in CI', { ...withoutCi, CI: 'true' }, 'old'],
        ['Writes outside of CI', withoutCi, 'new'],
    ] as const) {
        test(`${where} with unsafeCheckInCi`, async () => {
            const { path: cwd, cleanup } = await dir({ unsafeCleanup: true });
            try {
                const stale = Path.join(cwd, 'a.txt');
                await writeFile(stale, 'old');
                await writeFile(
                    Path.join(cwd, 'files.mjs'),
                    "export default { filePath: 'a.txt', content: 'new' };"
                );

                // In a process of its own, as whether it is CI is read once, on import. A failed check is the point in CI
                await execFileAsync(
                    process.execPath,
                    [
                        '--input-type=module',
                        '--eval',
                        `import { loadAndPopulateFiles } from 'load-populate-files';
                        const options = ${JSON.stringify({ cwd, unsafeCheckInCi: true })};
                        const isStale = await loadAndPopulateFiles({ filePath: 'files.mjs' }, options).then(
                            () => false,
                            error => error.name === 'PopulateFilesCheckError'
                        );
                        process.exitCode = isStale === ${content === 'old'} ? 0 : 1;`,
                    ],
                    { cwd: import.meta.dirname, env }
                );

                expect(await readFile(stale, 'utf8')).to.equal(content);
            } finally {
                await cleanup();
            }
        });
    }

    test('dry run', async () => {
        const result = await loadAndPopulateFiles(
            {
                filePath: './dist-test/data/not-populated.js',
            },
            {
                check: false,
                dryRun: true,
            }
        );

        expect(result).to.deep.equal([
            {
                filePath: Path.join(import.meta.dirname, '../../test/data/in-sync.json'),
                updated: false,
            },
            {
                filePath: Path.join(import.meta.dirname, '../../test/data/does-not-exist.json'),
                reason: 'file-not-exist',
                updated: true,
            },
        ]);
    });

    suite('failure', () => {
        test('Not found', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    {
                        filePath: './dist-test/data/does-not-exist.js',
                    },
                    {
                        check: false,
                    }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `Config file not found: ${Path.resolve('./dist-test/data/does-not-exist.js')}`
                );
            expect(thrown)
                .to.have.property('filePath')
                .that.equals(Path.resolve('./dist-test/data/does-not-exist.js'));
        });

        test('File fails to load', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    {
                        filePath: './dist-test/data/throws-error.js',
                    },
                    {
                        check: false,
                    }
                )
            ).to.be.rejectedWith(Error);
            expect(thrown).to.have.property('message').that.includes("Can't load me!");
        });

        test('Invalid export syntax', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    {
                        filePath: './dist-test/data/invalid-export.js',
                    },
                    {
                        check: false,
                    }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `The default export of ${Path.resolve('./dist-test/data/invalid-export.js')} is not populate-files input (an object with filePath and content, or an array of them):\n- filePath: must have required property 'filePath'`
                );
        });

        test('Names each invalid entry', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    { filePath: './dist-test/data/invalid-entries.js' },
                    { check: false }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `The default export of ${Path.resolve('./dist-test/data/invalid-entries.js')} is not populate-files input (an object with filePath and content, or an array of them):\n- [0].content: must have required property 'content'\n- [2].filePath: must be string`
                );
        });

        test('Default export is not an object', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    { filePath: './dist-test/data/string-export.js' },
                    { check: false }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `The default export of ${Path.resolve('./dist-test/data/string-export.js')} is not populate-files input (an object with filePath and content, or an array of them):\n- must be object`
                );
        });

        test('No default export', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    { filePath: './dist-test/data/named-export.js' },
                    { check: false }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `${Path.resolve('./dist-test/data/named-export.js')} has no default export, only files by name. Export the files to populate as its default: \`export default [...]\``
                );
        });

        test('No exports at all', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    { filePath: './dist-test/data/no-exports.js' },
                    { check: false }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `${Path.resolve('./dist-test/data/no-exports.js')} has no default export. Export the files to populate as its default: \`export default [...]\``
                );
        });

        test('Default export is a function', async () => {
            const thrown: unknown = await expect(
                loadAndPopulateFiles(
                    { filePath: './dist-test/data/function-export.js' },
                    { check: false }
                )
            ).to.be.rejectedWith(LoadPopulateFilesError);
            expect(thrown)
                .to.have.property('message')
                .that.equals(
                    `The default export of ${Path.resolve('./dist-test/data/function-export.js')} is a function. Export the files to populate themselves: an object, or an array of them`
                );
        });
    });
});
