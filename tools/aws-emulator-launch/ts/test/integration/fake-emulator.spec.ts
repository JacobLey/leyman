import type { Context } from 'mocha';
import type { AwsEmulator } from 'aws-emulator-launch';
import type { FakeEmulators } from '#test/helpers/fake-emulator.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    AwsEmulatorError,
    AwsEmulatorExitError,
    AwsEmulatorFileError,
    AwsEmulatorNotRunError,
    AwsEmulatorOptionError,
    AwsEmulatorStartTimeoutError,
    launchAwsEmulator,
} from 'aws-emulator-launch';
import { before, suite, test } from 'mocha-chain';
import { ca, credentials, fakeEmulators, shellQuote } from '#test/helpers/fake-emulator.js';

/**
 * Whether a process is still running.
 *
 * @param pid - Its id
 * @returns `true` while it runs
 */
const isRunning = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

/**
 * Whether a process is alive. Unlike {@link isRunning}, a zombie counts as dead: one whose parent exited is left to an
 * init process to reap, and a container's may never do so.
 *
 * @param pid - Its id
 * @returns `true` while it runs
 */
const isAlive = async (pid: number): Promise<boolean> => {
    let stat: string;
    try {
        stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    } catch {
        return false;
    }
    // The state follows the command, which is in parentheses: https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html
    const state = stat.slice(stat.lastIndexOf(')') + 2).charAt(0);
    return state !== 'Z';
};

/**
 * Finds the process that watches over an emulator, in case the process that started it ends first.
 *
 * @param pid - The emulator's process id
 * @returns Its process id, or `undefined` when none runs
 */
const findLifeline = async (pid: number): Promise<number | undefined> => {
    const entries = await readdir('/proc');
    const commands = await Promise.all(
        entries
            .filter(entry => /^\d+$/v.test(entry))
            .map(async entry => {
                try {
                    return { entry, command: await readFile(`/proc/${entry}/cmdline`, 'utf8') };
                } catch {
                    // It ended since it was listed
                    return { entry, command: '' };
                }
            })
    );
    const lifeline = commands.find(({ command }) =>
        command.includes(`\0aws-emulator-lifeline\0${pid}\0`)
    );
    return lifeline && Number(lifeline.entry);
};

/**
 * Waits for a condition. One that never holds is the test's timeout.
 *
 * @param isMet - Checked until it's `true`
 */
const until = async (isMet: () => Promise<boolean>): Promise<void> => {
    while (!(await isMet())) {
        await setTimeout(10);
    }
};

/**
 * Runs a script in a process of its own, where the package's name resolves to itself.
 *
 * @param script - An ES module, which has `launchAwsEmulator`
 * @returns The process
 */
const run = (script: string): ReturnType<typeof execFile> =>
    execFile(
        process.execPath,
        [
            '--input-type=module',
            '--eval',
            `import { launchAwsEmulator } from 'aws-emulator-launch'; ${script}`,
        ],
        { cwd: path.join(import.meta.dirname, '..', '..') }
    );

suite('launchAwsEmulator with a fake emulator', () => {
    const withFakes = before(async () => ({ fakes: await fakeEmulators() }));
    withFakes.after(async ({ fakes }) => {
        await fakes.remove();
    });

    /**
     * A fake emulator that writes its arguments and process id, prints the lines given, then runs until stopped.
     *
     * @param fakes - Where to write it
     * @param name - Its name
     * @param lines - What it prints, one line each
     * @returns Its path, and where it writes its arguments and process id
     */
    const serving = async (
        fakes: FakeEmulators,
        name: string,
        lines: readonly string[]
    ): Promise<{ binary: string; argsFile: string; pidFile: string }> => {
        const argsFile = path.join(fakes.dir, `${name}.args`);
        const pidFile = path.join(fakes.dir, `${name}.pid`);
        const binary = await fakes.write(
            name,
            [
                `echo "$@" > ${shellQuote(argsFile)}`,
                `echo $$ > ${shellQuote(pidFile)}`,
                ...lines.map(line => `echo ${shellQuote(line)}`),
                'exec sleep 30',
            ].join('\n')
        );
        return { binary, argsFile, pidFile };
    };

    withFakes.test('Reads the startup line, and the files it names', async ({ fakes }) => {
        const { binary } = await serving(fakes, 'reads', [await fakes.writeFiles('reads')]);

        const emulator = await launchAwsEmulator({ binary });
        await emulator.stop();

        expectTypeOf(emulator).toEqualTypeOf<AwsEmulator>();
        expect({ ...emulator, [Symbol.asyncDispose]: null, stop: null }).to.deep.equal({
            ca,
            endpoint: 'https://127.0.0.1:1234',
            region: 'eu-west-3',
            credentials: { accessKeyId: 'EMULATORKEY', secretAccessKey: 'EMULATORSECRET' },
            caFile: path.join(fakes.dir, 'reads-files', 'ca.pem'),
            [Symbol.asyncDispose]: null,
            stop: null,
        });
    });

    withFakes.test(
        'Ignores every other line, JSON or not, until the startup line',
        async ({ fakes }) => {
            const { binary } = await serving(fakes, 'ignores', [
                'This emulator collects usage and error telemetry',
                '',
                'null',
                '42',
                '{"fields":null}',
                '{"fields":"emulator server information"}',
                '{"fields":{"message":"aws-emulator emulator starting"}}',
                '{"fields":{"message":"emulator server information"}}',
                '{"fields":{"message":"emulator server information","endpoint_url":"https://127.0.0.1:1"}}',
                '{"fields":{"message":"emulator server information","endpoint_url":"https://127.0.0.1:1","config_file":"/c"}}',
                '{"fields":{"message":"emulator server information","config_file":"/c","ca_file":"/a"}}',
                '{"fields":{"message":"emulator server information","endpoint_url":"https://127.0.0.1:1","ca_file":"/a"}}',
                await fakes.writeFiles('ignores'),
            ]);

            const emulator = await launchAwsEmulator({ binary });
            await emulator.stop();

            expect(emulator.endpoint).to.equal('https://127.0.0.1:1234');
        }
    );

    withFakes.test('Skips the nested values of its config', async ({ fakes }) => {
        const { binary } = await serving(fakes, 'nested', [
            await fakes.writeFiles('nested', {
                config: ['[default]', 's3 =', '  region = nested', 'region = eu-west-3', ''].join(
                    '\n'
                ),
            }),
        ]);

        const emulator = await launchAwsEmulator({ binary });
        await emulator.stop();

        expect(emulator.region).to.equal('eu-west-3');
    });

    withFakes.test('Gives it no input', async ({ fakes }) => {
        const line = await fakes.writeFiles('no-input');
        // Reads until its input ends, which a pipe never would
        const binary = await fakes.write(
            'no-input',
            ['cat > /dev/null', `echo ${shellQuote(line)}`, 'exec sleep 30'].join('\n')
        );

        const emulator = await launchAwsEmulator({ binary });
        await emulator.stop();

        expect(emulator.region).to.equal('eu-west-3');
    });

    withFakes.test('Takes timeouts of 2147483647 ms', async ({ fakes }) => {
        const { binary } = await serving(fakes, 'longest', [await fakes.writeFiles('longest')]);

        const emulator = await launchAwsEmulator({
            binary,
            startTimeoutMs: 2_147_483_647,
            stopTimeoutMs: 2_147_483_647,
        });
        await emulator.stop();

        expect(emulator.region).to.equal('eu-west-3');
    });

    withFakes.test('Keeps it running past startTimeoutMs once it started', async ({ fakes }) => {
        const line = await fakes.writeFiles('keeps');
        const termFile = path.join(fakes.dir, 'keeps.term');
        // Records the SIGTERM of stop(), which a SIGKILL at the start timeout would have preempted
        const binary = await fakes.write(
            'keeps',
            [
                'sleep 30 &',
                'sleeping=$!',
                `trap 'kill $sleeping; echo terminated > ${shellQuote(termFile)}; exit 0' TERM`,
                `echo ${shellQuote(line)}`,
                'wait',
            ].join('\n')
        );
        const emulator = await launchAwsEmulator({ binary, startTimeoutMs: 1000 });

        // Expires after the start timeout would have, as it was set later
        await setTimeout(1000);
        await emulator.stop();

        expect(await readFile(termFile, 'utf8')).to.equal('terminated\n');
    });

    withFakes.test('Reads a startup line written in pieces', async ({ fakes }) => {
        const line = await fakes.writeFiles('pieces');
        const binary = await fakes.write(
            'pieces',
            [
                `printf '%s' ${shellQuote(line.slice(0, 20))}`,
                'sleep 0.1',
                `echo ${shellQuote(line.slice(20))}`,
                'exec sleep 30',
            ].join('\n')
        );

        const emulator = await launchAwsEmulator({ binary });
        await emulator.stop();

        expect(emulator.region).to.equal('eu-west-3');
    });

    withFakes.test(
        'Runs on a free port of 127.0.0.1 with authentication on, telemetry off, and an idle timeout',
        async ({ fakes }) => {
            const { binary, argsFile } = await serving(fakes, 'defaults', [
                await fakes.writeFiles('defaults'),
            ]);

            const emulator = await launchAwsEmulator({ binary });
            await emulator.stop();

            expect(await readFile(argsFile, 'utf8')).to.equal(
                '-b 127.0.0.1 -p 0 -a on --idle-timeout 600 -t off\n'
            );
        }
    );

    withFakes.test('Passes the idle timeout in seconds', async ({ fakes }) => {
        const { binary, argsFile } = await serving(fakes, 'options', [
            await fakes.writeFiles('options'),
        ]);

        const emulator = await launchAwsEmulator({
            binary,
            idleTimeoutMs: 2000,
        });
        await emulator.stop();

        expect(await readFile(argsFile, 'utf8')).to.equal(
            '-b 127.0.0.1 -p 0 -a on --idle-timeout 2 -t off\n'
        );
    });

    for (const idleTimeoutMs of [500, 1500, 0, -1000, Number.NaN]) {
        withFakes.test(
            `Refuses an idle timeout of ${idleTimeoutMs} ms, without starting it`,
            async ({ fakes }) => {
                await expect(
                    launchAwsEmulator({
                        binary: path.join(fakes.dir, 'missing'),
                        idleTimeoutMs,
                    })
                )
                    .to.be.rejectedWith(AwsEmulatorOptionError)
                    .and.eventually.include({
                        name: 'AwsEmulatorOptionError',
                        message: `idleTimeoutMs must be a positive whole number of seconds, got ${idleTimeoutMs}`,
                    });
            }
        );
    }

    for (const option of ['startTimeoutMs', 'stopTimeoutMs'] as const) {
        for (const value of [0, -1, Number.NaN, Infinity, 2_147_483_648]) {
            withFakes.test(
                `Refuses a ${option} of ${value}, without starting it`,
                async ({ fakes }) => {
                    await expect(
                        launchAwsEmulator({
                            binary: path.join(fakes.dir, 'missing'),
                            [option]: value,
                        })
                    )
                        .to.be.rejectedWith(AwsEmulatorOptionError)
                        .and.eventually.have.property(
                            'message',
                            `${option} must be a number of milliseconds above 0, at most 2147483647, got ${value}`
                        );
                }
            );
        }
    }

    withFakes.test('Kills it when it ignores SIGTERM', async ({ fakes }) => {
        const line = await fakes.writeFiles('stubborn');
        const pidFile = path.join(fakes.dir, 'stubborn.pid');
        // An ignored signal stays ignored across exec
        const binary = await fakes.write(
            'stubborn',
            [
                "trap '' TERM",
                `echo $$ > ${shellQuote(pidFile)}`,
                `echo ${shellQuote(line)}`,
                'exec sleep 30',
            ].join('\n')
        );
        const emulator = await launchAwsEmulator({ binary, stopTimeoutMs: 200 });

        await emulator.stop();

        expect(isRunning(Number(await readFile(pidFile, 'utf8')))).to.equal(false);
    });

    withFakes.test('Stops when a process it started still holds its output', async ({ fakes }) => {
        const line = await fakes.writeFiles('orphans');
        const pidFile = path.join(fakes.dir, 'orphans.pid');
        // The background sleep keeps the emulator's output open after the emulator exits
        const binary = await fakes.write(
            'orphans',
            [
                'sleep 30 &',
                `echo $! > ${shellQuote(pidFile)}`,
                `echo ${shellQuote(line)}`,
                "trap 'exit 0' TERM",
                'wait',
            ].join('\n')
        );
        const emulator = await launchAwsEmulator({ binary });
        const orphan = Number(await readFile(pidFile, 'utf8'));

        try {
            await emulator.stop();

            expect(isRunning(orphan)).to.equal(true);
        } finally {
            process.kill(orphan, 'SIGKILL');
        }
    });

    withFakes.test(
        'Kills it when the process that started it exits without stopping it',
        async ({ fakes }) => {
            const { binary, pidFile } = await serving(fakes, 'abandoned', [
                await fakes.writeFiles('abandoned'),
            ]);

            await promisify(execFile)(
                process.execPath,
                [
                    '--input-type=module',
                    '--eval',
                    `import { launchAwsEmulator } from 'aws-emulator-launch'; await launchAwsEmulator({ binary: ${JSON.stringify(binary)} }); process.exit(0);`,
                ],
                // Where the package's name resolves to itself
                { cwd: path.join(import.meta.dirname, '..', '..') }
            );
            const pid = Number(await readFile(pidFile, 'utf8'));

            // Without the kill, the fake emulator outlives the test's timeout
            while (await isAlive(pid)) {
                await setTimeout(10);
            }
        }
    );

    withFakes.test('Stops it when the process that started it is killed', async ({ fakes }) => {
        const { binary, pidFile } = await serving(fakes, 'orphaned', [
            await fakes.writeFiles('orphaned'),
        ]);
        const parent = run(
            `await launchAwsEmulator({ binary: ${JSON.stringify(binary)} }); console.log('started'); setInterval(() => {}, 1000);`
        );
        await once(parent.stdout!, 'data');
        const pid = Number(await readFile(pidFile, 'utf8'));
        expect(await isAlive(pid)).to.equal(true);

        parent.kill('SIGKILL');

        await until(async () => !(await isAlive(pid)));
        await until(async () => (await findLifeline(pid)) === undefined);
    });

    withFakes.test(
        'Kills it when the process that started it is killed, and it ignores SIGTERM',
        async ({ fakes }) => {
            const line = await fakes.writeFiles('stubborn-orphan');
            const pidFile = path.join(fakes.dir, 'stubborn-orphan.pid');
            const binary = await fakes.write(
                'stubborn-orphan',
                [
                    "trap '' TERM",
                    `echo $$ > ${shellQuote(pidFile)}`,
                    `echo ${shellQuote(line)}`,
                    'exec sleep 30',
                ].join('\n')
            );
            const parent = run(
                `await launchAwsEmulator({ binary: ${JSON.stringify(binary)}, stopTimeoutMs: 1 }); console.log('started'); setInterval(() => {}, 1000);`
            );
            await once(parent.stdout!, 'data');
            const pid = Number(await readFile(pidFile, 'utf8'));

            parent.kill('SIGKILL');

            await until(async () => !(await isAlive(pid)));
        }
    );

    withFakes.test('Never keeps the process that started it running', async ({ fakes }) => {
        const { binary, pidFile } = await serving(fakes, 'forgotten', [
            await fakes.writeFiles('forgotten'),
        ]);

        const [code] = (await once(
            run(`await launchAwsEmulator({ binary: ${JSON.stringify(binary)} });`),
            'exit'
        )) as [number | null];

        expect(code).to.equal(0);
        const pid = Number(await readFile(pidFile, 'utf8'));
        await until(async () => !(await isAlive(pid)));
    });

    withFakes.test('Keeps the process running while it stops', async ({ fakes }) => {
        const { binary } = await serving(fakes, 'awaited', [await fakes.writeFiles('awaited')]);

        const parent = run(
            `const emulator = await launchAwsEmulator({ binary: ${JSON.stringify(binary)} }); await emulator.stop(); console.log('stopped');`
        );
        const [output] = (await once(parent.stdout!, 'data')) as [string];

        expect(output).to.equal('stopped\n');
    });

    withFakes.test('Leaves no process behind once it stopped', async ({ fakes }) => {
        const { binary, pidFile } = await serving(fakes, 'clean', [
            await fakes.writeFiles('clean'),
        ]);
        const emulator = await launchAwsEmulator({ binary });
        const pid = Number(await readFile(pidFile, 'utf8'));
        expect(await findLifeline(pid)).to.be.a('number');

        await emulator.stop();

        await until(async () => (await findLifeline(pid)) === undefined);
    });

    withFakes.test('Stops it when its lifeline was killed', async ({ fakes }) => {
        const { binary, pidFile } = await serving(fakes, 'cut-loose', [
            await fakes.writeFiles('cut-loose'),
        ]);
        const emulator = await launchAwsEmulator({ binary });
        const pid = Number(await readFile(pidFile, 'utf8'));
        const lifeline = await findLifeline(pid);
        process.kill(lifeline!, 'SIGKILL');
        await until(async () => !(await isAlive(lifeline!)));

        await emulator.stop();

        expect(isRunning(pid)).to.equal(false);
    });

    withFakes.test('Stops it, and waits until it has exited', async ({ fakes }) => {
        const { binary, pidFile } = await serving(fakes, 'stops', [
            await fakes.writeFiles('stops'),
        ]);
        const emulator = await launchAwsEmulator({ binary });
        const pid = Number(await readFile(pidFile, 'utf8'));

        await emulator.stop();

        expect(isRunning(pid)).to.equal(false);
    });

    withFakes.test('Stops it at the end of an await using block', async ({ fakes }) => {
        const { binary, pidFile } = await serving(fakes, 'disposes', [
            await fakes.writeFiles('disposes'),
        ]);

        {
            await using emulator = await launchAwsEmulator({ binary });
            expect(emulator.region).to.equal('eu-west-3');
        }

        expect(isRunning(Number(await readFile(pidFile, 'utf8')))).to.equal(false);
    });

    withFakes.test(
        'Stops again, or after it exited on its own, without error',
        async ({ fakes }) => {
            const binary = await fakes.write(
                'exits',
                `echo ${shellQuote(await fakes.writeFiles('exits'))}`
            );
            const emulator = await launchAwsEmulator({ binary });

            await emulator.stop();
            await emulator.stop();
        }
    );

    withFakes.test(
        'Fails when the binary is missing, linking the install page',
        async ({ fakes }) => {
            const binary = path.join(fakes.dir, 'missing');

            await expect(launchAwsEmulator({ binary }))
                .to.be.rejectedWith(AwsEmulatorNotRunError, 'getting-started')
                .and.eventually.be.instanceOf(AwsEmulatorError)
                .and.include({ name: 'AwsEmulatorNotRunError', binary })
                .and.have.property('cause')
                .that.has.property('code', 'ENOENT');
        }
    );

    withFakes.test(
        'Fails when it exits before the startup line, with its output',
        async ({ fakes }) => {
            const binary = await fakes.write('crashes', 'echo "unknown option" >&2\nexit 3');

            await expect(launchAwsEmulator({ binary }))
                .to.be.rejectedWith(AwsEmulatorExitError, 'exited with code 3')
                .and.eventually.include({
                    name: 'AwsEmulatorExitError',
                    code: 3,
                    signal: null,
                    output: 'unknown option\n',
                });
        }
    );

    withFakes.test(
        'Fails when it is killed before the startup line, naming the signal',
        async ({ fakes }) => {
            const binary = await fakes.write('killed', 'kill -9 $$');

            await expect(launchAwsEmulator({ binary }))
                .to.be.rejectedWith(AwsEmulatorExitError, 'SIGKILL')
                .and.eventually.include({ code: null, signal: 'SIGKILL' });
        }
    );

    /**
     * A fake emulator that never prints the startup line, and answers `--version` with what is given.
     *
     * @param fakes - Where to write it
     * @param name - Its name
     * @param version - What `--version` prints, and its exit code
     * @returns Its path, and where it writes its process id
     */
    const silent = async (
        fakes: FakeEmulators,
        name: string,
        version: { readonly text: string; readonly code: number }
    ): Promise<{ binary: string; pidFile: string }> => {
        const pidFile = path.join(fakes.dir, `${name}.pid`);
        const binary = await fakes.write(
            name,
            [
                `if [ "$1" = --version ]; then printf %s ${shellQuote(version.text)}; exit ${version.code}; fi`,
                `echo $$ > ${shellQuote(pidFile)}`,
                `echo ${shellQuote('{"fields":{"message":"listening on 9297"}}')}`,
                'exec sleep 30',
            ].join('\n')
        );
        return { binary, pidFile };
    };

    withFakes.test('Kills it when the startup line never comes', async ({ fakes }) => {
        const { binary, pidFile } = await silent(fakes, 'silent', {
            text: 'Version: 1.0.200\nRelease date: 2026.01.01\n',
            code: 0,
        });

        await expect(launchAwsEmulator({ binary, startTimeoutMs: 200 }))
            .to.be.rejectedWith(AwsEmulatorStartTimeoutError)
            .and.eventually.include({
                name: 'AwsEmulatorStartTimeoutError',
                timeoutMs: 200,
                output: '{"fields":{"message":"listening on 9297"}}\n',
                version: '1.0.200',
            });
        expect(isRunning(Number(await readFile(pidFile, 'utf8')))).to.equal(false);
    });

    for (const version of ['1.0.200', '0.9.999']) {
        withFakes.test(`Blames version ${version} for a start timeout`, async ({ fakes }) => {
            const { binary } = await silent(fakes, `old-${version}`, {
                text: `Version: ${version}\n`,
                code: 0,
            });

            const error: unknown = await expect(
                launchAwsEmulator({ binary, startTimeoutMs: 200 })
            ).to.be.rejectedWith(
                AwsEmulatorStartTimeoutError,
                `Version ${version} is installed, but it needs version 1.0.290 or later`
            );

            expect(error).to.have.property('message').that.does.not.include('startTimeoutMs');
        });
    }

    for (const version of ['1.0.290', '1.1.0', '1.10.0', '2.0.0', '10.0.0']) {
        withFakes.test(
            `Blames the timeout, not version ${version}, for a start timeout`,
            async ({ fakes }) => {
                const { binary } = await silent(fakes, `new-${version}`, {
                    text: `Version: ${version}\n`,
                    code: 0,
                });

                await expect(launchAwsEmulator({ binary, startTimeoutMs: 200 })).to.be.rejectedWith(
                    AwsEmulatorStartTimeoutError,
                    `Version ${version} is installed, which prints it, so it needs longer than startTimeoutMs (200 ms) to start.`
                );
            }
        );
    }

    for (const [name, version] of [
        ['fails', { text: 'Version: 1.0.290\n', code: 1 }],
        ['prints no version', { text: 'unknown option\n', code: 0 }],
        ['prints a version within a line', { text: 'Release Version: 1.0.290\n', code: 0 }],
        ['prints a prerelease version', { text: 'Version: 1.0.290-beta\n', code: 0 }],
    ] as const) {
        withFakes.test(
            `Gives both causes of a start timeout when --version ${name}`,
            async ({ fakes }) => {
                const { binary } = await silent(
                    fakes,
                    `unknown-${name.replaceAll(' ', '-')}`,
                    version
                );

                await expect(launchAwsEmulator({ binary, startTimeoutMs: 200 }))
                    .to.be.rejectedWith(
                        AwsEmulatorStartTimeoutError,
                        'Either it needs longer than startTimeoutMs (200 ms) to start, or it needs version 1.0.290 or later'
                    )
                    .and.eventually.include({ version: null });
            }
        );
    }

    withFakes.test(
        'Gives both causes of a start timeout when --version hangs',
        async function (this: Context, { fakes }) {
            // --version gets 2 s
            this.timeout(30_000);
            const binary = await fakes.write(
                'hangs',
                [
                    'if [ "$1" = --version ]; then exec sleep 30; fi',
                    `echo ${shellQuote('{"fields":{"message":"listening on 9297"}}')}`,
                    'exec sleep 30',
                ].join('\n')
            );

            await expect(launchAwsEmulator({ binary, startTimeoutMs: 200 }))
                .to.be.rejectedWith(AwsEmulatorStartTimeoutError, 'Either it needs longer')
                .and.eventually.include({ version: null });
        }
    );

    test('Treats a start timeout constructed without a version as unknown', () => {
        expectTypeOf(AwsEmulatorStartTimeoutError).toBeConstructibleWith(200, 'output\n');

        const error = new AwsEmulatorStartTimeoutError(200, 'output\n');

        expect(error).to.include({ timeoutMs: 200, output: 'output\n', version: null });
        expect(error.message).to.include(
            'Either it needs longer than startTimeoutMs (200 ms) to start, or it needs version 1.0.290 or later'
        );
    });

    withFakes.test('Stops it when a file the startup line names is missing', async ({ fakes }) => {
        const line = await fakes.writeFiles('unreadable');
        const { binary, pidFile } = await serving(fakes, 'unreadable', [
            line.replace('ca.pem', 'missing.pem'),
        ]);

        await expect(launchAwsEmulator({ binary }))
            .to.be.rejectedWith(AwsEmulatorFileError)
            .and.eventually.include({
                name: 'AwsEmulatorFileError',
                message: `Could not read AWS Emulator's ${path.join(fakes.dir, 'unreadable-files', 'missing.pem')}: it could not be read`,
                file: path.join(fakes.dir, 'unreadable-files', 'missing.pem'),
            })
            .and.have.property('cause')
            .that.has.property('code', 'ENOENT');
        expect(isRunning(Number(await readFile(pidFile, 'utf8')))).to.equal(false);
    });

    withFakes.test('Fails when its keys are missing one', async ({ fakes }) => {
        const line = await fakes.writeFiles('keyless', {
            emulator_credentials: credentials.replace(/^aws_secret_access_key.*$/mv, ''),
        });
        const { binary } = await serving(fakes, 'keyless', [line]);

        await expect(launchAwsEmulator({ binary }))
            .to.be.rejectedWith(AwsEmulatorFileError, 'aws_secret_access_key')
            .and.eventually.include({
                file: path.join(fakes.dir, 'keyless-files', 'emulator_credentials'),
            });
    });
});
