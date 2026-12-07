import { mkdir, rm, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { EntryScript, runAsMain } from '#entry-script';
import { ExpectedError } from '#expected-error';
import { MainNotImplementedError } from '#not-implemented-error';
import entryScriptInstance from '#test/data/entry-script-instance.js';
import EntryScriptStatic from '#test/data/entry-script-static.js';
import { tracker } from '#test/data/tracker.js';

suite('EntryScript', () => {
    suite('runAsMain', () => {
        beforeEach(() => {
            delete tracker.value;
            expect(tracker.value).to.equal(undefined);
        });

        test('static', async () => {
            await runAsMain(Path.resolve(import.meta.dirname, '../../data/entry-script-static.js'));

            expect(tracker.value).to.equal(EntryScriptStatic);
        });

        test('success', async () => {
            await runAsMain(
                Path.resolve(import.meta.dirname, '../../data/entry-script-instance.js')
            );

            expect(tracker.value).to.equal(entryScriptInstance);
        });

        test('Path with characters that are special in a URL', async () => {
            const dir = Path.resolve(import.meta.dirname, '../../data/has#hash%20');
            await mkdir(dir, { recursive: true });
            try {
                const file = Path.join(dir, 'entry.js');
                await writeFile(
                    file,
                    "export { EntryScriptStatic as default } from '../tracker.js';\n"
                );

                await runAsMain(file);

                expect(tracker.value).to.equal(EntryScriptStatic);
            } finally {
                await rm(dir, { recursive: true, force: true });
            }
        });

        suite('failure', () => {
            test('Static method not implemented', async () => {
                const thrown: unknown = await expect(
                    runAsMain(
                        Path.resolve(
                            import.meta.dirname,
                            '../../data/entry-script-static-invalid.js'
                        )
                    )
                ).to.be.rejectedWith(MainNotImplementedError);
                expect(thrown)
                    .to.have.property('message')
                    .that.equals(
                        'The static main() is not implemented on EntryScriptInstance. Implement static main(argv), or, if it implements main(argv) on its instances, export an instance as the default: `export default new EntryScriptInstance();`'
                    );
            });

            test('Instance method not implemented', async () => {
                const thrown: unknown = await expect(
                    runAsMain(
                        Path.resolve(
                            import.meta.dirname,
                            '../../data/entry-script-instance-invalid.js'
                        )
                    )
                ).to.be.rejectedWith(MainNotImplementedError);
                expect(thrown)
                    .to.have.property('message')
                    .that.equals(
                        'main() is not implemented on the instance of EntryScriptStatic. Implement main(argv), or, if it implements the static main(argv), export the class itself as the default: `export default EntryScriptStatic;`'
                    );
            });

            test('EntryScript exported only by name', async () => {
                const thrown: unknown = await expect(
                    runAsMain(
                        Path.resolve(import.meta.dirname, '../../data/entry-script-no-default.js')
                    )
                ).to.be.rejectedWith(ExpectedError);
                expect(thrown)
                    .to.have.property('message')
                    .that.equals(
                        `${Path.resolve(import.meta.dirname, '../../data/entry-script-no-default.js')} has no default export, so its EntryScript "ForgotDefault" did not run. Export it as the default: \`export default ForgotDefault;\``
                    );
            });

            test('Anonymous class', async () => {
                const thrown: unknown = await expect(
                    class extends EntryScript {}.main([])
                ).to.be.rejectedWith(MainNotImplementedError);
                expect(thrown)
                    .to.have.property('message')
                    .that.equals(
                        'The static main() is not implemented on the anonymous EntryScript subclass. Implement static main(argv), or, if it implements main(argv) on its instances, export an instance as the default'
                    );
            });

            test('Constructed without a class name', () => {
                const error = new MainNotImplementedError(true);

                expect(error.name).to.equal('MainNotImplementedError');
                expect(error.message).to.equal(
                    'main() is not implemented on the instance of the anonymous EntryScript subclass. Implement main(argv), or, if it implements the static main(argv), export the class itself as the default'
                );
            });

            test('No URL exists', async () => {
                await runAsMain();
            });

            test('URL is not js file', async () => {
                await runAsMain('/does/not/exist');
            });

            test('Different entry point', async () => {
                await runAsMain(process.argv[1]);
            });

            test('Entry module is not EntryScript', async () => {
                await runAsMain(import.meta.url);
            });

            test('Entry module exports an object that only inherits from an EntryScript', async () => {
                await runAsMain(
                    Path.resolve(import.meta.dirname, '../../data/entry-script-prototype.js')
                );

                expect(tracker.value).to.equal(undefined);
            });

            test('Entry module exports an EntryScript by name, beside another default', async () => {
                await runAsMain(
                    Path.resolve(import.meta.dirname, '../../data/entry-script-other-default.js')
                );

                expect(tracker.value).to.equal(undefined);
            });

            test('Entry module has no default export, nor an EntryScript', async () => {
                await runAsMain(
                    Path.resolve(import.meta.dirname, '../../data/not-entry-script.js')
                );
            });
        });
    });
});
