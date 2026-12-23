import type { ChildProcess } from 'node:child_process';
import type { Stream, Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';

/**
 * Waits for a line, or for its input to end. Only the process that started it holds the other end of that input, so it
 * ends when that process does, however it ended. It then stops the process given: `SIGTERM`, then `SIGKILL` once the
 * seconds given have passed. A line means there's nothing left to stop.
 *
 * A Ctrl-C reaches every process of the terminal, this one too, which has to outlive the one it watches.
 */
const script = `trap '' HUP INT TERM
read -r line && exit
kill -TERM "$1" || exit
waited=0
while [ "$waited" -lt "$2" ]; do
    sleep 1
    kill -0 "$1" || exit
    waited=$((waited + 1))
done
kill -KILL "$1"`;

const msPerSecond = 1000;

/**
 * Stops a child's pipe from keeping this process running. It is a socket, which its type leaves out
 * (https://nodejs.org/api/child_process.html#optionsdetached unrefs one).
 *
 * @param pipe - One of a child's `stdin`, `stdout` or `stderr`
 */
export const unrefPipe = (pipe: Stream): void => {
    (pipe as unknown as { readonly unref: () => void }).unref();
};

/**
 * Holds a lifeline's input open until the child it watches has exited, then lets it go.
 *
 * @param lifeline - The process that watches
 * @param stdin - Its input
 * @param child - The process it watches
 * @rejects {unknown} When the lifeline couldn't start, or ended first
 */
const hold = async (
    lifeline: ChildProcess,
    stdin: Writable,
    child: ChildProcess
): Promise<void> => {
    // Never what keeps this process running
    lifeline.unref();
    await once(lifeline, 'spawn');
    unrefPipe(stdin);
    child.once('exit', () => {
        stdin.end('\n');
    });
    await finished(stdin);
};

/**
 * Stops a child when this process ends without having done so, even by a signal no listener can handle (`SIGKILL`, the
 * kernel out of memory). It costs a sleeping `/bin/sh` for as long as the child runs. Where there's no `/bin/sh`, as on
 * Windows, it does nothing.
 *
 * @param child - A running child of this process
 * @param stopTimeoutMs - How long it may take to exit after `SIGTERM`, rounded up to a second
 */
export const attachLifeline = (child: ChildProcess, stopTimeoutMs: number): void => {
    const lifeline = spawn(
        '/bin/sh',
        [
            '-c',
            script,
            // Its name in a list of processes
            'aws-emulator-lifeline',
            String(child.pid),
            String(Math.ceil(stopTimeoutMs / msPerSecond)),
        ],
        { stdio: ['pipe', 'ignore', 'ignore'] }
    );
    // Without a lifeline the emulator works as well, and `stop()` too
    void Promise.allSettled([hold(lifeline, lifeline.stdin, child)]);
};
