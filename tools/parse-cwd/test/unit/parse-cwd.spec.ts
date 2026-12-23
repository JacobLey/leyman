import Path from 'node:path';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import * as ParseCwd from 'parse-cwd';

suite('parseCwd', () => {
    test('Defaults to process.cwd()', async () => {
        const cwd = await ParseCwd.parseCwd();
        expect(cwd).to.equal(process.cwd());
    });

    test('Resolves relative to process.cwd()', async () => {
        const cwd = await ParseCwd.parseCwd(Path.relative(process.cwd(), import.meta.dirname));
        expect(cwd).to.equal(import.meta.dirname);
    });

    suite('Allows file path', () => {
        test('As string', async () => {
            const cwd = await ParseCwd.parseCwd(import.meta.url);
            expect(cwd).to.equal(import.meta.dirname);
        });

        test('As URL', async () => {
            const cwd = await ParseCwd.parseCwd(new URL(import.meta.url));
            expect(cwd).to.equal(import.meta.dirname);
        });

        suite('Allows options', () => {
            test('As string', async () => {
                const cwd = await ParseCwd.parseCwd({
                    cwd: import.meta.url,
                });
                expect(cwd).to.equal(import.meta.dirname);
            });

            test('As URL', async () => {
                const cwd = await ParseCwd.parseCwd({
                    cwd: new URL(import.meta.url),
                });
                expect(cwd).to.equal(import.meta.dirname);
            });

            test('As null', async () => {
                const cwd = await ParseCwd.parseCwd({ cwd: null });
                expect(cwd).to.equal(process.cwd());
            });

            test('As Empty', async () => {
                const cwd = await ParseCwd.parseCwd({});
                expect(cwd).to.equal(process.cwd());
            });
        });

        suite('Gives one path whatever the form', () => {
            test('Directory URL', async () => {
                const cwd = await ParseCwd.parseCwd(new URL('./', import.meta.url));
                expect(cwd).to.equal(import.meta.dirname);
            });

            test('Directory URL as string', async () => {
                const { href } = new URL('./', import.meta.url);
                const cwd = await ParseCwd.parseCwd(href);
                expect(cwd).to.equal(import.meta.dirname);
            });

            test('Directory path with a trailing slash', async () => {
                const cwd = await ParseCwd.parseCwd(`${import.meta.dirname}${Path.sep}`);
                expect(cwd).to.equal(import.meta.dirname);
            });

            test('Keeps the slash of the root', async () => {
                const cwd = await ParseCwd.parseCwd(new URL('file:///'));
                expect(cwd).to.equal(Path.resolve('/'));
            });
        });

        test('Allows null', async () => {
            const cwd = await ParseCwd.parseCwd(null);
            expect(cwd).to.equal(process.cwd());
        });

        test('Allows a URL of another realm', async () => {
            const { href } = new URL(import.meta.url);
            const foreignUrl = { href, [Symbol.toStringTag]: 'URL' } as unknown as URL;

            const cwd = await ParseCwd.parseCwd(foreignUrl);
            expect(cwd).to.equal(import.meta.dirname);
        });

        for (const { name, cwd } of [
            { name: 'A number', cwd: 123 },
            { name: 'False', cwd: false },
            { name: 'An array', cwd: ['a', 'b'] },
            { name: 'An option that is a number', cwd: { cwd: 123 } },
        ]) {
            test(`${name} is refused, rather than taken as process.cwd()`, async () => {
                await expect(ParseCwd.parseCwd(cwd as never)).to.be.rejectedWith(
                    TypeError,
                    'cwd must be a path or a URL, not '
                );
            });
        }

        test('Throws on non-found', async () => {
            const thrown: unknown = await expect(
                ParseCwd.parseCwd('/not/found')
            ).to.be.rejectedWith(Error);
            expect(thrown).to.include({
                message: 'Directory not found: /not/found',
            });
            expect(thrown).to.have.nested.property('cause.code', 'ENOENT');
        });

        test('Throws not found under a file', async () => {
            const underFile = Path.join(import.meta.filename, 'child');
            const thrown: unknown = await expect(ParseCwd.parseCwd(underFile)).to.be.rejectedWith(
                Error,
                `Directory not found: ${underFile}`
            );
            expect(thrown).to.have.nested.property('cause.code', 'ENOTDIR');
        });

        test('Rethrows other errors', async () => {
            const tooLong = Path.join(import.meta.dirname, 'a'.repeat(1000));
            const thrown: unknown = await expect(ParseCwd.parseCwd(tooLong)).to.be.rejectedWith(
                Error
            );
            expect(thrown).to.have.property('code', 'ENAMETOOLONG');
        });
    });
});
