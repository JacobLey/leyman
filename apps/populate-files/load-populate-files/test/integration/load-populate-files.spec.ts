import Path from 'node:path';
import { expect } from '@leyman/expect';
import { loadAndPopulateFiles, LoadPopulateFilesError } from 'load-populate-files';
import { suite, test } from 'mocha-chain';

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
