import { exec } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import {
    copyProject,
    dropAll,
    migrate,
    migrateTracked,
    uniquePrefix,
    withoutCi,
} from '#test/helpers/project.js';

const execAsync = promisify(exec);
const bin = Path.join(import.meta.dirname, '../../bin.mjs');

suite('cli', () => {
    test('--help', async () => {
        const result = await execAsync(`${bin} --help`);

        expect(result.stdout).to.contain(
            'Migrate an empty database and write its schema to a file'
        );
    });

    test('--version', async () => {
        const result = await execAsync(`${bin} --version`);

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
    });

    test('Requires --migrate', async () => {
        const thrown: unknown = await expect(execAsync(bin)).to.be.rejectedWith(Error);

        expect(thrown)
            .to.have.property('stderr')
            .that.includes('Missing required argument: migrate');
    });

    suite('snapshot', () => {
        const withProject = beforeEach(async () => ({
            project: await copyProject(),
            prefix: uniquePrefix(),
        }));
        withProject.afterEach(async ({ project, prefix }) => {
            await Promise.all([project.cleanup(), dropAll(prefix)]);
        });

        withProject.test('Writes schema.sql', async ({ project, prefix }) => {
            await execAsync(`${bin} --write --prefix ${prefix} --migrate '${migrate}'`, {
                cwd: project.path,
            });

            expect(await readFile(Path.join(project.path, 'schema.sql'), 'utf8')).to.include(
                'CREATE TABLE'
            );
        });

        withProject.test('Keeps the rows of each --data table', async ({ project, prefix }) => {
            await execAsync(`${bin} --write --prefix ${prefix} --data public.applied`, {
                cwd: project.path,
                // eslint-disable-next-line n/no-process-env -- The command sees the server, as any run would
                env: { ...process.env, PG_DOLLY_SCHEMA_MIGRATE: migrateTracked },
            });

            expect(await readFile(Path.join(project.path, 'schema.sql'), 'utf8')).to.include(
                'INSERT INTO public.applied'
            );
        });

        withProject.test(
            'Fails --check when schema.sql is missing',
            async ({ project, prefix }) => {
                const thrown: unknown = await expect(
                    execAsync(`${bin} --check --prefix ${prefix} --migrate '${migrate}'`, {
                        cwd: project.path,
                    })
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('code', 1);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('not up to date. Reason: file-not-exist')
                    .and.not.include('    at ');
            }
        );

        for (const [where, env] of [
            ['in CI', { ...withoutCi, CI: 'true' }],
            ['outside of CI', withoutCi],
        ] as const) {
            for (const flag of ['', '--check', '--ci']) {
                withProject.test(
                    `Checks with ${flag || 'no flag'} ${where}, and ends with how to write`,
                    async ({ project, prefix }) => {
                        await writeFile(Path.join(project.path, 'schema.sql'), 'old');

                        const thrown: unknown = await expect(
                            execAsync(`${bin} ${flag} --prefix ${prefix} --migrate '${migrate}'`, {
                                cwd: project.path,
                                env,
                            })
                        ).to.be.rejectedWith(Error);

                        expect(thrown).to.have.property('code', 1);
                        expect(thrown)
                            .to.have.property('stderr')
                            .that.matches(
                                /schema\.sql not up to date\. Reason: content-changed [^\n]+\nTo update it, run the same command with --write\n$/v
                            );
                        expect(
                            await readFile(Path.join(project.path, 'schema.sql'), 'utf8')
                        ).to.equal('old');
                    }
                );
            }

            for (const flag of ['--write', '--no-check', '--no-ci']) {
                withProject.test(`Writes with ${flag} ${where}`, async ({ project, prefix }) => {
                    await execAsync(`${bin} ${flag} --prefix ${prefix} --migrate '${migrate}'`, {
                        cwd: project.path,
                        env,
                    });

                    expect(await readdir(project.path)).to.include('schema.sql');
                });
            }
        }

        for (const flags of ['--write --check', '--write --ci']) {
            withProject.test(`Refuses ${flags}`, async ({ project, prefix }) => {
                await expect(
                    execAsync(`${bin} ${flags} --prefix ${prefix} --migrate '${migrate}'`, {
                        cwd: project.path,
                    })
                ).to.be.rejectedWith(/mutually exclusive/v);

                expect(await readdir(project.path)).to.not.include('schema.sql');
            });
        }

        withProject.test(
            "Prints pg_dump's error, without the password or a stack trace",
            async ({ project, prefix }) => {
                const thrown: unknown = await expect(
                    execAsync(
                        `${bin} --write --prefix ${prefix} --migrate '${migrate}' --data public.missing`,
                        { cwd: project.path }
                    )
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('code', 1);
                // `DATABASE_URL` is `postgres://postgres:postgres@...`
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('no matching tables were found')
                    .and.not.include(':postgres@')
                    .and.not.include('    at ');
            }
        );

        withProject.test(
            'Says which server it could not reach, without a stack trace',
            async ({ project, prefix }) => {
                const thrown: unknown = await expect(
                    execAsync(`${bin} --write --prefix ${prefix} --migrate '${migrate}'`, {
                        cwd: project.path,
                        env: {
                            // eslint-disable-next-line n/no-process-env -- Everything else as the test runs with
                            ...process.env,
                            // Nothing listens on port 1
                            DATABASE_URL: 'postgres://postgres:secret@127.0.0.1:1/postgres',
                        },
                    })
                ).to.be.rejectedWith(Error);

                expect(thrown).to.include({
                    code: 1,
                    stderr: 'Could not connect to the Postgres server of DATABASE_URL, at 127.0.0.1:1: connect ECONNREFUSED 127.0.0.1:1\n',
                });
            }
        );

        withProject.test(
            'Prints the stack trace of an unexpected error',
            async ({ project, prefix }) => {
                const thrown: unknown = await expect(
                    execAsync(`${bin} --write --prefix ${prefix} --migrate '${migrate}'`, {
                        cwd: project.path,
                        env: {
                            // eslint-disable-next-line n/no-process-env -- Everything else as the test runs with
                            ...process.env,
                            // Connects, and can't create anything
                            PGOPTIONS: '-c default_transaction_read_only=on',
                        },
                    })
                ).to.be.rejectedWith(Error);

                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('cannot execute CREATE DATABASE in a read-only transaction')
                    .and.includes('    at ');
            }
        );

        withProject.test(
            'Prints the error of a failed migration, without a stack trace',
            async ({ project, prefix }) => {
                const thrown: unknown = await expect(
                    execAsync(`${bin} --write --prefix ${prefix} --migrate 'exit 3'`, {
                        cwd: project.path,
                    })
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('code', 1);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('exit code 3')
                    .and.not.include('    at ');
            }
        );

        withProject.test(
            'Takes the migrate command from PG_DOLLY_SCHEMA_MIGRATE',
            async ({ project, prefix }) => {
                await execAsync(`${bin} --write --prefix ${prefix}`, {
                    cwd: project.path,
                    // eslint-disable-next-line n/no-process-env -- Everything else as the test runs with
                    env: { ...process.env, PG_DOLLY_SCHEMA_MIGRATE: migrate },
                });

                expect(await readFile(Path.join(project.path, 'schema.sql'), 'utf8')).to.include(
                    'CREATE TABLE'
                );
            }
        );

        withProject.test('Takes --cwd and --file', async ({ project, prefix }) => {
            await execAsync(
                `${bin} --write --cwd ${project.path} --file structure.sql --prefix ${prefix} --migrate '${migrate}'`
            );

            expect(await readFile(Path.join(project.path, 'structure.sql'), 'utf8')).to.include(
                'CREATE TABLE'
            );
        });
    });
});
