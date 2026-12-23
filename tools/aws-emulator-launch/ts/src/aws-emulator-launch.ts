import type { ChildProcess } from 'node:child_process';
import type { StartupLine } from '#internal/lib/startup.js';
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
    AwsEmulatorExitError,
    AwsEmulatorFileError,
    AwsEmulatorNotRunError,
    AwsEmulatorOptionError,
    AwsEmulatorStartTimeoutError,
} from '#internal/lib/errors.js';
import { attachLifeline, unrefPipe } from '#internal/lib/lifeline.js';
import { parseIni, parseStartupLine } from '#internal/lib/startup.js';

export type { AwsClientConfig, AwsEmulatorConnection } from '#internal/lib/client-config.js';
export { awsClientConfig } from '#internal/lib/client-config.js';
export {
    AwsEmulatorError,
    AwsEmulatorExitError,
    AwsEmulatorFileError,
    AwsEmulatorNotRunError,
    AwsEmulatorOptionError,
    AwsEmulatorStartTimeoutError,
} from '#internal/lib/errors.js';

/**
 * How to start the emulator. Every option has a default.
 */
export interface LaunchAwsEmulatorOptions {
    /**
     * The emulator's executable, a path or a name looked up on `PATH`.
     *
     * @default 'aws-emulator'
     */
    readonly binary?: string;
    /**
     * Milliseconds without an API call after which the emulator exits on its own (`--idle-timeout`). It is stopped when
     * its process ends in any way, so this only matters to one nobody uses while that process runs on. The emulator takes
     * whole seconds, so this must be a positive multiple of 1000.
     *
     * @default 600000
     */
    readonly idleTimeoutMs?: number;
    /**
     * Milliseconds to wait for the startup line, after which the emulator is killed. Above 0, and at most 2147483647.
     *
     * @default 10000
     */
    readonly startTimeoutMs?: number;
    /**
     * Milliseconds `stop()` waits for the emulator to exit after `SIGTERM`, after which it is killed. Above 0, and at most
     * 2147483647.
     *
     * @default 10000
     */
    readonly stopTimeoutMs?: number;
}

/**
 * A running emulator, and what a client needs to reach it.
 */
export interface AwsEmulator {
    /**
     * Where it serves every AWS API, such as `https://127.0.0.1:43085`.
     */
    readonly endpoint: string;
    /**
     * The region of its config file.
     */
    readonly region: string;
    /**
     * This run's keys, which requests are signed with, since authentication is on.
     */
    readonly credentials: {
        readonly accessKeyId: string;
        readonly secretAccessKey: string;
    };
    /**
     * Its certificate authority, as PEM, for a client to trust. `awsClientConfig()` passes it to an AWS SDK client.
     */
    readonly ca: string;
    /**
     * The path of the same certificate authority, for a client that only takes a file. It is deleted when the
     * emulator stops.
     */
    readonly caFile: string;
    /**
     * Stops the emulator (`SIGTERM`), which deletes its files, and resolves once it has exited. One that hasn't exited
     * within `stopTimeoutMs` is killed (`SIGKILL`), leaving its files behind. Calling it again, or after the emulator
     * exited on its own, just waits for that exit.
     */
    readonly stop: () => Promise<void>;
    /**
     * The same as `stop()`, for `await using`.
     */
    readonly [Symbol.asyncDispose]: () => Promise<void>;
}

const defaultBinary = 'aws-emulator';
const defaultIdleTimeoutMs = 600_000;
const msPerSecond = 1000;
const defaultStartTimeoutMs = 10_000;
const defaultStopTimeoutMs = 10_000;
/**
 * How long the emulator's output is still read once it has exited, before its pipes are closed: a process it started
 * could otherwise hold them open, and keep `stop()` waiting, as long as that process runs.
 */
const waitDelayMs = 1000;
/**
 * The longest delay `setTimeout` takes. It turns a longer one, and one that isn't a number or is below 1, into 1 ms:
 * https://nodejs.org/api/timers.html#settimeoutcallback-delay-args
 */
const maxTimeoutMs = 2_147_483_647;
/**
 * How long `--version` may take, when a start timed out, before the version counts as unknown.
 */
const versionTimeoutMs = 2000;

/**
 * Emulators this process started that haven't exited.
 */
const running = new Set<ChildProcess>();
const exitListener = { isAdded: false };

/**
 * Kills the emulators still running as this process exits, so one it never stopped (it called `process.exit()`, threw
 * an uncaught exception, or a test runner skipped the cleanup) doesn't run on until its idle timeout. Only killing
 * works there, as nothing asynchronous runs on `exit`. Node.js runs no `exit` listener for a process killed by a
 * signal, such as `SIGKILL`: then the lifeline stops the emulator.
 */
const killRunning = (): void => {
    for (const child of running) {
        child.kill('SIGKILL');
    }
};

/**
 * Asks the binary its version (`aws-emulator --version` prints `Version: 1.0.290` first).
 *
 * @param binary - The emulator's executable
 * @returns Its version, or `null` when it fails, or prints none
 */
const installedVersion = async (binary: string): Promise<string | null> =>
    new Promise(resolve => {
        execFile(
            binary,
            ['--version'],
            { encoding: 'utf8', timeout: versionTimeoutMs },
            (error, stdout) => {
                resolve(
                    error
                        ? null
                        : (/^Version: (?<version>\d+\.\d+\.\d+)$/mv.exec(stdout)?.groups?.version ??
                              null)
                );
            }
        );
    });

/**
 * Reads a file the startup line named.
 *
 * @param file - The file's path
 * @returns The file's text
 * @rejects {AwsEmulatorFileError} When it can't be read
 */
const readNamedFile = async (file: string): Promise<string> => {
    try {
        return await readFile(file, 'utf8');
    } catch (error) {
        throw new AwsEmulatorFileError(file, 'it could not be read', { cause: error });
    }
};

/**
 * Reads one value of an AWS config or credentials file.
 *
 * @param file - Where it was read from, for an error
 * @param text - What it holds
 * @param key - Which value
 * @returns What the file holds under the key
 * @throws {AwsEmulatorFileError} When the file doesn't hold it
 */
const iniValue = (file: string, text: string, key: string): string => {
    const value = parseIni(text).get(key) ?? '';
    if (value === '') {
        throw new AwsEmulatorFileError(file, `it has no ${key}`);
    }
    return value;
};

/**
 * Starts AWS Emulator on a free port of 127.0.0.1, with authentication on and telemetry off, and waits until it
 * serves requests. It never outlives this process, and once started never keeps it running.
 *
 * @param options - How to start it
 * @returns Where it serves, its region, keys and certificate authority, and how to stop it
 * @rejects {AwsEmulatorNotRunError} When the binary can't be run
 * @rejects {AwsEmulatorExitError} When the emulator exits before it starts
 * @rejects {AwsEmulatorStartTimeoutError} When it doesn't start within `startTimeoutMs`
 * @rejects {AwsEmulatorFileError} When a file its startup line names can't be read
 * @rejects {AwsEmulatorOptionError} When `idleTimeoutMs` isn't a positive whole number of seconds, or `startTimeoutMs` or
 * `stopTimeoutMs` isn't a number above 0 and at most 2147483647 (`setTimeout`'s limit)
 */
export const launchAwsEmulator = async (
    options: LaunchAwsEmulatorOptions = {}
): Promise<AwsEmulator> => {
    const {
        binary = defaultBinary,
        idleTimeoutMs = defaultIdleTimeoutMs,
        startTimeoutMs = defaultStartTimeoutMs,
        stopTimeoutMs = defaultStopTimeoutMs,
    } = options;
    if (!Number.isSafeInteger(idleTimeoutMs / msPerSecond) || idleTimeoutMs <= 0) {
        throw new AwsEmulatorOptionError(
            `idleTimeoutMs must be a positive whole number of seconds, got ${idleTimeoutMs}`
        );
    }
    for (const [name, value] of [
        ['startTimeoutMs', startTimeoutMs],
        ['stopTimeoutMs', stopTimeoutMs],
    ] as const) {
        // Written so `NaN` fails too
        if (!(value > 0 && value <= maxTimeoutMs)) {
            throw new AwsEmulatorOptionError(
                `${name} must be a number of milliseconds above 0, at most ${maxTimeoutMs}, got ${value}`
            );
        }
    }
    const child = spawn(
        binary,
        [
            // Only the address its certificate covers, whatever EMULATOR_BIND_ADDRESS says
            '-b',
            '127.0.0.1',
            '-p',
            '0',
            '-a',
            'on',
            '--idle-timeout',
            String(idleTimeoutMs / msPerSecond),
            // Off always wins over EMULATOR_TELEMETRY and the config file, while on can't override them (`aws-emulator --help`)
            '-t',
            'off',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    running.add(child);
    if (!exitListener.isAdded) {
        process.on('exit', killRunning);
        exitListener.isAdded = true;
    }
    // One that couldn't be run has no id
    if (child.pid !== undefined) {
        attachLifeline(child, stopTimeoutMs);
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    // 'close' waits for the pipes too, so they're closed a moment after the exit
    let waitDelay: ReturnType<typeof setTimeout> | undefined;
    child.once('exit', () => {
        waitDelay = setTimeout(() => {
            child.stdout.destroy();
            child.stderr.destroy();
        }, waitDelayMs);
    });
    const closed = new Promise<void>(resolve => {
        child.once('close', () => {
            running.delete(child);
            clearTimeout(waitDelay);
            resolve();
        });
    });
    let stopping: Promise<void> | undefined;
    const stop = async (): Promise<void> => {
        stopping ??= (async () => {
            // Waited for, unlike while it runs
            child.ref();
            // Each does nothing once it has exited
            child.kill('SIGTERM');
            const killTimer = setTimeout(() => {
                child.kill('SIGKILL');
            }, stopTimeoutMs);
            await closed;
            clearTimeout(killTimer);
        })();
        await stopping;
    };

    // Output is kept until it starts, for an error to show
    let output = '';
    let partialLine = '';
    let hasTimedOut = false;
    const keepOutput = (chunk: string): void => {
        output += chunk;
    };
    const startup = new Promise<StartupLine>((resolve, reject) => {
        child.on('error', error => {
            reject(new AwsEmulatorNotRunError(binary, error));
        });
        child.stdout.on('data', (chunk: string) => {
            const lines = (partialLine + chunk).split('\n');
            partialLine = lines.pop()!;
            const parsed = lines.map(line => parseStartupLine(line)).find(line => line !== null);
            // A line read once it was being killed doesn't count
            if (parsed && !hasTimedOut) {
                resolve(parsed);
            }
        });
        // Rejecting does nothing once it has started
        child.once('close', (code, signal) => {
            if (hasTimedOut) {
                // Only a timeout asks the version, to tell whether the timeout or the version is to blame
                void installedVersion(binary).then(version => {
                    reject(new AwsEmulatorStartTimeoutError(startTimeoutMs, output, version));
                });
            } else {
                reject(new AwsEmulatorExitError(code, signal, output));
            }
        });
    });
    child.stdout.on('data', keepOutput);
    child.stderr.on('data', keepOutput);
    const timer = setTimeout(() => {
        hasTimedOut = true;
        // It may be stuck, so it isn't asked to stop. The error is thrown once it has exited
        child.kill('SIGKILL');
    }, startTimeoutMs);

    let startupLine: StartupLine;
    try {
        startupLine = await startup;
    } finally {
        clearTimeout(timer);
        // Its output is still read, so it never blocks on a full pipe, but no longer kept
        child.stdout.removeAllListeners('data').resume();
        child.stderr.removeAllListeners('data').resume();
    }

    try {
        // Its keys are written beside its config
        const credentialsFile = path.join(
            path.dirname(startupLine.configFile),
            'emulator_credentials'
        );
        const [ca, config, credentials] = await Promise.all([
            readNamedFile(startupLine.caFile),
            readNamedFile(startupLine.configFile),
            readNamedFile(credentialsFile),
        ]);
        // A process that forgets to stop it still ends, and the emulator with it
        child.unref();
        unrefPipe(child.stdout);
        unrefPipe(child.stderr);
        return {
            endpoint: startupLine.endpoint,
            region: iniValue(startupLine.configFile, config, 'region'),
            credentials: {
                accessKeyId: iniValue(credentialsFile, credentials, 'aws_access_key_id'),
                secretAccessKey: iniValue(credentialsFile, credentials, 'aws_secret_access_key'),
            },
            caFile: startupLine.caFile,
            [Symbol.asyncDispose]: stop,
            ca,
            stop,
        };
    } catch (error) {
        await stop();
        throw error;
    }
};
