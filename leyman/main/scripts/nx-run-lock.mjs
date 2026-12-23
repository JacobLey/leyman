// An Nx plugin that lets one Nx run at a time work in a worktree. Two at once corrupt it: one run's build empties
// `dist/` while the other tests or archives it, and Nx then caches the half-written build as a success, for every
// worktree that shares the cache.
//
// A run takes the lock before its first task, and waits for the run that has it. The lock is a listening socket in
// Linux's abstract namespace, named after the worktree, so the kernel frees it however the run ends (`kill -9`
// included) with no stale file to clean up, and a waiting run sees its connection close the moment it is free.
//
// Nx hashes the workspace's files before this hook, as it builds the project graph. A run that waited while a file
// changed would cache what it builds from the new file under the old one's hash, so it fails, and is to be run again.
// It fails too when the other run is still going after nearly 10 minutes, which is all Nx gives a hook.
//
// A lock that doesn't work never stops a run: where there is no abstract namespace (any system but Linux), when the
// socket can't be made, or in the Nx daemon, which outlives the run and would keep the lock, it says so and goes on.
//
// - An Nx run started by a task of the run that has the lock doesn't take it. Tasks inherit `NX_RUN_LOCK`, which names
//   the lock and the process that has it.
// - A dev server would keep the lock for as long as it is up, so its target starts it with `exec node nx-run-lock.mjs
//   release <command>`, which gives the lock up once the builds it depends on are done, and becomes the command. The
//   `exec` leaves no shell behind that is still a task of the run.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Under the 10 minutes after which Nx fails a hook with a message of its own
const defaultMaxWaitMs = 570_000;
// Set only by the tests
const maxWaitMs = Number(process.env.NX_RUN_LOCK_MAX_WAIT_MS ?? defaultMaxWaitMs);
// How long to wait for the run that has the lock to say what it is, or for its socket to answer at all
const greetingMs = 2000;
const unreachableMs = 5000;
const reconnectMs = 50;
// How long to wait for the tasks of a run that is gone, one of which may be a server left running for good
const maxOrphanWaitMs = 30_000;
const orphanPollMs = 250;

const digestLength = 32;
const maxGitOutput = 1_073_741_824;
const msPerSecond = 1000;

/**
 * A run that must not go on, as opposed to a lock that doesn't work.
 */
class RunRefusedError extends Error {
    name = 'RunRefusedError';
}

/**
 * Names the lock, which is also its address.
 *
 * @param workspaceRoot - root of the worktree
 * @returns a name no other worktree has
 */
const lockName = workspaceRoot => {
    const digest = createHash('sha256').update(realpathSync(workspaceRoot)).digest('hex');
    return `nx-run-${digest.slice(0, digestLength)}`;
};

/**
 * Hashes every file Git would commit, as Nx does.
 *
 * @param workspaceRoot - root of the worktree
 * @returns the hash of each file, by path
 */
const hashFiles = workspaceRoot => {
    const git = (args, input) =>
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Git is on the PATH wherever this repo is
        execFileSync('git', args, {
            cwd: workspaceRoot,
            encoding: 'utf8',
            maxBuffer: maxGitOutput,
            input,
        });
    const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
        .split('\0')
        .filter(file =>
            lstatSync(path.join(workspaceRoot, file), { throwIfNoEntry: false })?.isFile()
        );
    const paths = files.map(file => `${file}\n`).join('');
    const hashes = git(['hash-object', '--stdin-paths'], paths).split('\n');
    return new Map(files.map((file, index) => [file, hashes[index]]));
};

/**
 * Finds a file that isn't as it was.
 *
 * @param workspaceRoot - root of the worktree
 * @param before - hashes of its files earlier
 * @returns path of a file added, changed or removed since, if any
 */
const findChange = (workspaceRoot, before) => {
    const after = hashFiles(workspaceRoot);
    const files = new Set([...before.keys(), ...after.keys()]);
    return files.values().find(file => before.get(file) !== after.get(file));
};

/**
 * Tells whether a process is a task of a run that had the lock and is gone.
 *
 * @param pid - the process
 * @param name - what `lockName` returned
 * @returns whether it is
 */
const isOrphan = (pid, name) => {
    try {
        const variable = `NX_RUN_LOCK=${name}:`;
        const holder = readFileSync(`/proc/${pid}/environ`, 'latin1')
            .split('\0')
            .find(entry => entry.startsWith(variable))
            ?.slice(variable.length);
        return holder !== undefined && !existsSync(`/proc/${holder}`);
    } catch {
        // Another user's, or ended since
        return false;
    }
};

/**
 * Finds what is still going of runs that are gone: tasks outlive a run that is killed outright (`kill -9`, out of
 * memory), and go on writing to `dist/`.
 *
 * @param name - what `lockName` returned
 * @returns process ids
 */
const findOrphans = name =>
    readdirSync('/proc').filter(entry => /^\d+$/v.test(entry) && isOrphan(entry, name));

// The lock this process has, if any
const held = { release: () => {} };

/**
 * Takes the lock if it is free.
 *
 * @param name - what `lockName` returned
 * @param holder - what to tell the runs that wait for this one
 * @returns whether this process has the lock now
 * @rejects {Error} when the socket can't be made
 */
const didTakeLock = async (name, holder) => {
    const waiting = new Set();
    const server = createServer(socket => {
        waiting.add(socket);
        // A waiting run that is stopped resets the connection
        socket.on('error', () => {});
        socket.on('close', () => waiting.delete(socket));
        // The only thing anyone sends is a request to release the lock
        socket.once('data', () => {
            held.release();
        });
        socket.write(`${JSON.stringify(holder)}\n`);
    });
    server.listen(`\0${name}`);
    try {
        await once(server, 'listening');
    } catch (error) {
        if (error.code === 'EADDRINUSE') {
            return false;
        }
        throw error;
    }
    held.release = () => {
        server.close();
        for (const socket of waiting) {
            socket.destroy();
        }
    };
    // Having the lock is no reason for a finished run to stay
    server.unref();
    return true;
};

/**
 * Describes the run that has the lock.
 *
 * @param greeting - what it says of itself, if it did
 * @returns its command, process and age
 */
const describeHolder = greeting => {
    if (!greeting) {
        return 'another Nx run';
    }
    const { command, pid, startedAt } = JSON.parse(String(greeting));
    const seconds = Math.round((Date.now() - startedAt) / msPerSecond);
    return `\`${command}\` (pid ${pid}, started ${seconds}s ago)`;
};

/**
 * Waits for the run that has the lock to give it up.
 *
 * @param name - what `lockName` returned
 * @param options - required
 * @param options.deadline - when to stop waiting
 * @param options.onWait - called once it is known that there is a run to wait for
 * @returns whether there was a run to wait for
 * @rejects {RunRefusedError} at the deadline
 */
const didWaitForHolder = async (name, { deadline, onWait }) => {
    const socket = connect(`\0${name}`);
    let isConnected = false;
    socket.once('connect', () => {
        isConnected = true;
    });
    const greeted = new Promise(resolve => {
        socket.once('data', resolve);
    });
    // Always followed by `close`
    socket.on('error', () => {});
    const closed = new Promise(resolve => {
        socket.once('close', () => resolve());
    });

    const greeting = await Promise.race([
        greeted,
        closed,
        sleep(greetingMs, undefined, { ref: false }),
    ]);
    if (!isConnected || socket.closed) {
        socket.destroy();
        return isConnected;
    }
    const other = describeHolder(greeting);
    // First, as what this prints invites an edit
    onWait();
    console.log(`\nWaiting for the Nx run in progress in this worktree to finish: ${other}`);

    const leftMs = Math.max(deadline - Date.now(), 0);
    await Promise.race([closed, sleep(leftMs, undefined, { ref: false })]);
    const { closed: isOver } = socket;
    socket.destroy();
    if (!isOver) {
        throw new RunRefusedError(
            `The Nx run in progress in this worktree is still going: ${other}. Run this again once it finishes`
        );
    }
    return true;
};

/**
 * Waits for what is left of runs that are gone, though not for good.
 *
 * @param name - what `lockName` returned
 * @param onWait - called once it is known that there is something to wait for
 */
const waitForOrphans = async (name, onWait) => {
    let orphans = findOrphans(name);
    if (orphans.length === 0) {
        return;
    }
    onWait();
    console.log(`\nWaiting for what is left of an Nx run that is gone: pid ${orphans.join(', ')}`);

    const deadline = Date.now() + maxOrphanWaitMs;
    while (orphans.length > 0 && Date.now() < deadline) {
        await sleep(orphanPollMs);
        orphans = findOrphans(name);
    }
    if (orphans.length > 0) {
        console.warn(
            `\nGoing on, though these are still running. Kill them if they are not meant to be: pid ${orphans.join(', ')}`
        );
    }
};

/**
 * Takes the lock, once no other run in the worktree has it or left tasks behind.
 *
 * @param name - what `lockName` returned
 * @param options - required
 * @param options.workspaceRoot - root of the worktree
 * @param options.holder - what to tell the runs that wait for this one
 * @rejects {RunRefusedError} when the other run takes too long, or a file changed during the wait
 * @rejects {Error} when the lock doesn't work
 */
const takeLock = async (name, { workspaceRoot, holder }) => {
    const deadline = Date.now() + maxWaitMs;
    let before = null;
    const onWait = () => {
        before ??= hashFiles(workspaceRoot);
    };

    let reachedAt = Date.now();
    while (!(await didTakeLock(name, holder))) {
        if (await didWaitForHolder(name, { deadline, onWait })) {
            reachedAt = Date.now();
        } else if (Date.now() - reachedAt > unreachableMs) {
            throw new Error('its socket is taken, and nothing answers on it');
        } else {
            // Most likely freed between the two calls
            await sleep(reconnectMs);
        }
    }
    await waitForOrphans(name, onWait);

    const change = before && findChange(workspaceRoot, before);
    if (change) {
        throw new RunRefusedError(
            `${change} changed while this run waited for another, after Nx had hashed it. Run this again`
        );
    }
};

/**
 * Tells why this process can't have a lock, however free it is.
 *
 * @param pid - the run's process
 * @returns the reason, if any
 */
const findObstacle = pid => {
    if (process.platform !== 'linux') {
        return 'it needs Linux';
    }
    return readFileSync(`/proc/${pid}/cmdline`, 'latin1').includes('daemon/server/start')
        ? 'the Nx daemon is on, and would keep it after the run'
        : null;
};

/**
 * Takes the lock before the first task of a run.
 *
 * @param _options - none
 * @param context - the run
 * @param context.argv - its command line
 * @param context.workspaceRoot - root of the worktree
 * @rejects {RunRefusedError} when the run can't have the lock, though it works
 */
export const preTasksExecution = async (_options, { argv, workspaceRoot }) => {
    const name = lockName(workspaceRoot);
    if (process.env.NX_RUN_LOCK?.startsWith(`${name}:`)) {
        return;
    }
    // Nx runs a plugin in a worker, a child of the run
    const pid = globalThis.NX_PLUGIN_WORKER ? process.ppid : process.pid;
    // Nx passes on what a hook adds to its environment to every task
    process.env.NX_RUN_LOCK = `${name}:${pid}`;
    try {
        const obstacle = findObstacle(pid);
        if (obstacle) {
            throw new Error(obstacle);
        }
        const args = argv.slice(2);
        const holder = { command: ['nx', ...args].join(' '), startedAt: Date.now(), pid };
        await takeLock(name, { workspaceRoot, holder });
    } catch (error) {
        if (error instanceof RunRefusedError) {
            held.release();
            throw error;
        }
        console.warn(
            `\nThe lock that keeps Nx runs in one worktree apart doesn't work here: ${error.message}. Don't start another run until this one ends`
        );
    }
};

/**
 * Gives up the lock after the last task of a run.
 */
export const postTasksExecution = () => {
    held.release();
};

if (import.meta.main) {
    const [action, ...command] = process.argv.slice(2);
    if (action !== 'release' || command.length === 0) {
        throw new Error('Usage: node nx-run-lock.mjs release <command> [args...]');
    }
    if (process.env.NX_RUN_LOCK && process.platform === 'linux') {
        const [name] = process.env.NX_RUN_LOCK.split(':', 1);
        const socket = connect(`\0${name}`);
        // Already free
        socket.on('error', () => {});
        // It only closes once what it was sent is read
        socket.resume();
        socket.end('release');
        await once(socket, 'close');
    }
    // Replaces this process, so Nx's signals reach the command. Without the variable, as it no longer is part of the run
    process.execve('/usr/bin/env', ['env', '-u', 'NX_RUN_LOCK', ...command], process.env);
}
