import type { ChildProcess } from 'node:child_process';

/**
 * Where to install AWS Emulator, for an error that can't find it or finds one too old.
 */
const installPage = 'https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html';

/**
 * Base of every error `aws-emulator-launch` throws.
 */
export abstract class AwsEmulatorError extends Error {}

/**
 * The binary couldn't be run: most often it isn't installed, or isn't on `PATH`.
 */
export class AwsEmulatorNotRunError extends AwsEmulatorError {
    public readonly binary: string;
    public constructor(binary: string, cause: unknown) {
        super(
            `Could not run ${binary}. Install AWS Emulator (${installPage}), or pass its path as \`binary\``,
            {
                cause,
            }
        );
        this.name = 'AwsEmulatorNotRunError';
        this.binary = binary;
    }
}

/**
 * The emulator exited before it printed its startup line, for instance on an option it doesn't know.
 */
export class AwsEmulatorExitError extends AwsEmulatorError {
    public readonly code: number | null;
    public readonly signal: ChildProcess['signalCode'];
    public readonly output: string;
    public constructor(code: number | null, signal: ChildProcess['signalCode'], output: string) {
        const ended =
            code === null ? `was stopped by ${String(signal)}` : `exited with code ${code}`;
        super(`AWS Emulator ${ended} before it started. Its output:\n${output}`);
        this.name = 'AwsEmulatorExitError';
        this.code = code;
        this.signal = signal;
        this.output = output;
    }
}

/**
 * The first release that prints the startup line.
 */
const minimumVersion = '1.0.290';

/**
 * Whether a version is at least `minimumVersion`.
 *
 * @param version - `major.minor.patch`
 * @returns `true` when it prints the startup line
 */
const isSupported = (version: string): boolean => {
    const parts = version.split('.').map(Number);
    const minimum = minimumVersion.split('.').map(Number);
    const differs = minimum.findIndex((part, i) => parts[i] !== part);
    return differs === -1 || parts[differs]! > minimum[differs]!;
};

/**
 * The emulator didn't print its startup line in time, so it was killed. Either it needs longer than `startTimeoutMs`,
 * or it is a release before 1.0.290, which prints a different line, so always ends here. The message blames only the
 * cause the installed version (`aws-emulator --version`) leaves, or gives both when it can't be read.
 */
export class AwsEmulatorStartTimeoutError extends AwsEmulatorError {
    public readonly timeoutMs: number;
    public readonly output: string;
    /**
     * The installed version, as `--version` printed it, or `null` when it printed none.
     */
    public readonly version: string | null;
    /**
     * @param timeoutMs - the `startTimeoutMs` it waited
     * @param output - what the emulator printed
     * @param version - the installed version, or `null` (the default) when unknown, which gives both causes
     */
    public constructor(timeoutMs: number, output: string, version: string | null = null) {
        const raise = `it needs longer than startTimeoutMs (${timeoutMs} ms) to start`;
        const upgrade = `it needs version ${minimumVersion} or later (${installPage})`;
        let cause: string;
        if (version === null) {
            cause = `Either ${raise}, or ${upgrade}.`;
        } else if (isSupported(version)) {
            cause = `Version ${version} is installed, which prints it, so ${raise}.`;
        } else {
            cause = `Version ${version} is installed, but ${upgrade}.`;
        }
        super(
            `AWS Emulator didn't print its startup line within ${timeoutMs} ms, so it was killed. ${cause} Its output:\n${output}`
        );
        this.name = 'AwsEmulatorStartTimeoutError';
        this.timeoutMs = timeoutMs;
        this.output = output;
        this.version = version;
    }
}

/**
 * A file the startup line named couldn't be read, or lacks what it should hold (the region, the keys, a certificate),
 * so the emulator was stopped.
 */
export class AwsEmulatorFileError extends AwsEmulatorError {
    public readonly file: string;
    public constructor(file: string, reason: string, options?: ErrorOptions) {
        super(`Could not read AWS Emulator's ${file}: ${reason}`, options);
        this.name = 'AwsEmulatorFileError';
        this.file = file;
    }
}

/**
 * An option that can't be passed to the emulator, such as an `idleTimeoutMs` that isn't whole seconds. The emulator
 * isn't started.
 */
export class AwsEmulatorOptionError extends AwsEmulatorError {
    public constructor(message: string) {
        super(message);
        this.name = 'AwsEmulatorOptionError';
    }
}
