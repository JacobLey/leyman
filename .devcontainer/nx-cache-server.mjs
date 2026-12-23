/**
 * Minimal Nx self-hosted remote cache server.
 *
 * Implements the HTTP contract Nx uses when `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` is set:
 *   GET /v1/cache/{hash} -> 200 tarball | 404
 *   PUT /v1/cache/{hash} -> 200 stored | 409 already exists
 * and, for a result that turns out wrong, which Nx never replaces:
 *   DELETE /v1/cache/{hash} -> 204 deleted | 404. Only from the directory: an upstream keeps its own.
 *
 * Every worktree's devcontainer runs its own instance, but all of them point at the same
 * directory, so a task cached in one worktree is a cache hit in every other worktree.
 *
 * Each file is one task result, timestamped when it was stored (reads don't touch it). A result older than `NX_CACHE_SERVER_MAX_AGE_DAYS` is never
 * served, and is deleted at startup and every hour after, so the directory doesn't grow forever.
 *
 * With `NX_CACHE_SERVER_MAX_SIZE_GB`, those sweeps also delete the results read longest ago until the directory is
 * under that size, which it can pass between sweeps. Each read is recorded in the file's access time, as a mount with
 * `relatime` or `noatime` wouldn't record it reliably.
 *
 * With `NX_CACHE_SERVER_UPSTREAM` (the hosted cache, `infra/nx-cache`), it is a tier in front of another
 * cache server:
 * - A result it doesn't have is read from the upstream, and kept, timestamped when the upstream stored it
 *   (its `Last-Modified`), so it expires here when it does there.
 * - Results are only written to the upstream with `NX_CACHE_SERVER_UPSTREAM_WRITE=github-oidc`: in a GitHub
 *   Actions job with `id-token: write`, each upload carries an OIDC token for `NX_CACHE_SERVER_OIDC_AUDIENCE`.
 *   The upstream decides who may write (CI on `main`), so this never needs a secret.
 * - With `NX_CACHE_SERVER_REFRESH_AFTER_DAYS` too, a result it serves that was stored longer ago than that is uploaded
 *   again after serving it, so a result that is still read never expires upstream, and Nx never waits for the upload.
 *   SIGTERM finishes those uploads before exiting, so CI waits for that before the job ends. One that doesn't finish
 *   is uploaded on a later read. The upstream must accept a result that old being replaced (the hosted cache's
 *   `refreshAfterDays`).
 * - The upstream failing is a miss, never an error: Nx runs the task instead. After a few failures to reach it in a
 *   row it isn't asked again for a minute, so being offline doesn't cost a wait per task.
 * - An upload that fails with a server error or a broken connection is sent once more. One failure is one line,
 *   `Writing <hash> ... upstream failed`, and on exit so are all the uploads skipped while the upstream wasn't asked,
 *   `Writing <count> results upstream failed`: CI turns each such line into a warning.
 *
 * A number it can't read, such as `5GB`, stops it at startup, before it deletes anything.
 *
 * Uses only Node built-ins so it runs before (and independently of) `pnpm install`.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const cacheDir = process.env.NX_CACHE_SERVER_DIR ?? '/cache';

/**
 * Read a number from the environment. An empty value counts as unset, since that is how Compose and GitHub Actions
 * pass a variable that has no value.
 *
 * @param name - the variable
 * @param unit - what it counts, for the error
 * @param canBeZero - whether 0 means something
 * @returns the number, or null when it isn't set
 * @throws {Error} when it isn't a plain number, or is a 0 that means nothing
 */
const readNumber = (name, unit, canBeZero = false) => {
    const text = process.env[name] ?? '';
    if (text === '') {
        return null;
    }
    if (!/^\d+(?:\.\d+)?$/v.test(text) || (Number(text) === 0 && !canBeZero)) {
        throw new Error(
            `${name} must be a number${canBeZero ? '' : ' above 0'} (${unit}), written without a unit, got ${JSON.stringify(text)}`
        );
    }
    return Number(text);
};

const dayMs = 24 * 60 * 60 * 1000;
// As anywhere, port 0 is any free one, which the line logged once it listens names
const port = readNumber('NX_CACHE_SERVER_PORT', 'a port', true) ?? 3000;
const maxAgeMs = (readNumber('NX_CACHE_SERVER_MAX_AGE_DAYS', 'days') ?? 7) * dayMs;
const maxSizeGb = readNumber('NX_CACHE_SERVER_MAX_SIZE_GB', 'gigabytes');
const maxSizeBytes = maxSizeGb === null ? null : maxSizeGb * 1024 * 1024 * 1024;
const refreshAfterDays = readNumber('NX_CACHE_SERVER_REFRESH_AFTER_DAYS', 'days');
const sweepIntervalMs = 60 * 60 * 1000;
const hashPattern = /^\/v1\/cache\/(?<hash>[\w\-]+)$/v;
// Without a trailing slash, so `${upstream}/v1/...` is one
const upstream = process.env.NX_CACHE_SERVER_UPSTREAM?.replace(/\/+$/v, '') || null;
const writesUpstream =
    upstream !== null && process.env.NX_CACHE_SERVER_UPSTREAM_WRITE === 'github-oidc';
const oidcAudience = process.env.NX_CACHE_SERVER_OIDC_AUDIENCE ?? 'leyman-nx-cache';
const refreshAfterMs =
    writesUpstream && refreshAfterDays !== null ? refreshAfterDays * dayMs : null;
// Reading a result is quick, but a large one uploads for a while
const upstreamReadTimeoutMs = 60 * 1000;
const upstreamWriteTimeoutMs = 5 * 60 * 1000;
// The upstream answers a read well within this, whatever the size of the result that follows
const upstreamHeadersTimeoutMs = 5 * 1000;
// Failures to reach the upstream in a row before leaving it alone, and for how long
const maxUpstreamFailures = 3;
const upstreamPauseMs = 60 * 1000;
// A quiet week makes most of a run's results due at once, which shouldn't saturate the runner's connection
const maxConcurrentRefreshes = 4;

if (writesUpstream && !process.env.ACTIONS_ID_TOKEN_REQUEST_URL) {
    throw new Error(
        'NX_CACHE_SERVER_UPSTREAM_WRITE=github-oidc needs a GitHub Actions job with `id-token: write`'
    );
}

await mkdir(cacheDir, { recursive: true });

const isExpired = ({ mtimeMs }) => Date.now() - mtimeMs > maxAgeMs;

// An expired result counts as missing, so it is replaced rather than served
const isFresh = async path => {
    try {
        return !isExpired(await stat(path));
    } catch {
        return false;
    }
};

// Keeps the timestamp a result's age is measured from
const recordRead = async file => {
    try {
        const { mtime } = await stat(file);
        await utimes(file, new Date(), mtime);
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.error(`Recording a read of ${file} failed`, err);
        }
    }
};

// Deletes the results read longest ago until the rest fit, skipping any read since they were listed
const evictOverMaxSize = async results => {
    let size = results.reduce((total, result) => total + result.size, 0);
    if (size <= maxSizeBytes) {
        return;
    }
    let evicted = 0;
    for (const { path, atimeMs, size: resultSize } of results.toSorted(
        (a, b) => a.atimeMs - b.atimeMs
    )) {
        if (size <= maxSizeBytes) {
            break;
        }
        try {
            if ((await stat(path)).atimeMs === atimeMs) {
                await rm(path, { force: true });
                size -= resultSize;
                evicted++;
            }
        } catch (err) {
            if (err.code !== 'ENOENT') {
                console.error(`Evicting ${path} failed`, err);
            }
        }
    }
    console.log(`Evicted results: ${evicted}`);
};

// Also removes temp files left by an interrupted write. Other worktrees' servers sweep the same
// directory, so a file may already be gone.
const sweep = async () => {
    let expired = 0;
    const results = [];
    for (const name of await readdir(cacheDir)) {
        const path = join(cacheDir, name);
        try {
            const stats = await stat(path);
            if (isExpired(stats)) {
                await rm(path, { force: true });
                expired++;
            } else if (name.endsWith('.tar')) {
                results.push({ path, atimeMs: stats.atimeMs, size: stats.size });
            }
        } catch (err) {
            if (err.code !== 'ENOENT') {
                console.error(`Expiring ${name} failed`, err);
            }
        }
    }
    console.log(`Expired results: ${expired}`);
    if (maxSizeBytes !== null) {
        await evictOverMaxSize(results);
    }
};

/**
 * Write a stream to a file, through a unique temp file then a rename, so concurrent writers (other worktrees)
 * never observe a partial artifact.
 */
const writeAtomically = async (file, stream, storedAt) => {
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random()}.tmp`;
    try {
        await pipeline(stream, createWriteStream(tmp));
        if (storedAt) {
            await utimes(tmp, storedAt, storedAt);
        }
        await rename(tmp, file);
    } finally {
        await rm(tmp, { force: true });
    }
};

let upstreamFailures = 0;
let upstreamPausedUntil = 0;
const isUpstreamPaused = () => Date.now() < upstreamPausedUntil;
// Uploads skipped during a pause, reported together on exit
let skippedUploads = 0;

const recordUpstreamAnswer = () => {
    upstreamFailures = 0;
};

/**
 * Count a failure to reach the upstream, and pause it once there were too many in a row. After the pause a single
 * failure pauses it again. An answer, even an error, isn't one: it costs no wait.
 *
 * @param err - what a request to the upstream, or reading its body, rejected with
 */
const recordUpstreamFailure = err => {
    // `fetch` rejects with a TypeError when the network fails. Others are this machine's, such as a full disk
    if (!(err instanceof TypeError || err.name === 'TimeoutError')) {
        return;
    }
    upstreamFailures++;
    if (upstreamFailures >= maxUpstreamFailures && !isUpstreamPaused()) {
        upstreamPausedUntil = Date.now() + upstreamPauseMs;
        console.error(
            `The upstream couldn't be reached ${upstreamFailures} times in a row: going without it for ${upstreamPauseMs / 1000} s`
        );
    }
};

/**
 * Request a result from the upstream, with a short limit on how long it takes to start answering, and a longer one on
 * the whole of it.
 */
const fetchResult = async hash => {
    const unanswered = new AbortController();
    const timer = setTimeout(() => {
        unanswered.abort(
            new DOMException(
                `No answer within ${upstreamHeadersTimeoutMs / 1000} s`,
                'TimeoutError'
            )
        );
    }, upstreamHeadersTimeoutMs);
    try {
        return await fetch(`${upstream}/v1/cache/${hash}`, {
            signal: AbortSignal.any([
                unanswered.signal,
                AbortSignal.timeout(upstreamReadTimeoutMs),
            ]),
        });
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Copy a result from the upstream into the cache directory.
 *
 * @returns whether the upstream had a fresh result
 */
const readUpstream = async (hash, file) => {
    if (isUpstreamPaused()) {
        return false;
    }
    try {
        const response = await fetchResult(hash);
        if (response.status !== 200 || !response.body) {
            await response.body?.cancel();
            recordUpstreamAnswer();
            if (response.status !== 404) {
                console.error(`Reading ${hash} from upstream failed: HTTP ${response.status}`);
            }
            return false;
        }
        const lastModified = Date.parse(response.headers.get('last-modified') ?? '');
        const storedAt = Number.isNaN(lastModified) ? null : new Date(lastModified);
        await writeAtomically(file, Readable.fromWeb(response.body), storedAt);
        recordUpstreamAnswer();
        return isFresh(file);
    } catch (err) {
        recordUpstreamFailure(err);
        console.error(`Reading ${hash} from upstream failed`, err);
        return false;
    }
};

/**
 * A GitHub Actions OIDC token for the upstream, reused until a minute before it expires (they only last minutes,
 * and a CI run writes for longer).
 */
let oidcToken = null;
const getOidcToken = async () => {
    if (oidcToken && oidcToken.expiresAt - 60 * 1000 > Date.now()) {
        return oidcToken.value;
    }
    const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
    url.searchParams.set('audience', oidcAudience);
    const response = await fetch(url, {
        headers: { authorization: `bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
        signal: AbortSignal.timeout(upstreamReadTimeoutMs),
    });
    if (!response.ok) {
        throw new Error(`Requesting an OIDC token failed: HTTP ${response.status}`);
    }
    const { value } = await response.json();
    const { exp } = JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString());
    oidcToken = { expiresAt: exp * 1000, value };
    return value;
};

/**
 * Send a stored result to the upstream.
 *
 * @returns the response's status and body
 */
const sendUpstream = async (hash, file, size) => {
    const response = await fetch(`${upstream}/v1/cache/${hash}`, {
        method: 'PUT',
        body: Readable.toWeb(createReadStream(file)),
        duplex: 'half',
        headers: {
            authorization: `Bearer ${await getOidcToken()}`,
            'content-length': String(size),
            'content-type': 'application/octet-stream',
        },
        signal: AbortSignal.timeout(upstreamWriteTimeoutMs),
    });
    // Read rather than canceled: it's short, and canceling breaks the connection mid-response
    return { status: response.status, text: await response.text() };
};

/**
 * Upload a stored result to the upstream. A result it already has (409) is fine. A server error or a broken connection
 * is tried once more, since nothing uploads the result later; a timeout isn't, having taken minutes already.
 *
 * @returns whether the upstream stored it
 */
const writeUpstream = async (hash, file, isRetry = false) => {
    if (isUpstreamPaused()) {
        skippedUploads++;
        return false;
    }
    try {
        const { size } = await stat(file);
        const { status, text } = await sendUpstream(hash, file, size);
        recordUpstreamAnswer();
        if (status >= 500 && !isRetry) {
            return writeUpstream(hash, file, true);
        }
        if (status !== 200 && status !== 409) {
            // On one line, which CI turns into a warning, so a body of HTML (Cloudflare's 413) doesn't split it
            const body = text
                .replaceAll(/<[^>]*>/gv, ' ')
                .replaceAll(/\s+/gv, ' ')
                .trim();
            console.error(
                `Writing ${hash} (${(size / 1e6).toFixed(1)} MB) upstream failed: HTTP ${status} ${body}`
            );
        }
        return status === 200;
    } catch (err) {
        recordUpstreamFailure(err);
        if (err instanceof TypeError && !isRetry) {
            return writeUpstream(hash, file, true);
        }
        console.error(`Writing ${hash} upstream failed`, err);
        return false;
    }
};

/**
 * Upload a result again if it was stored more than `refreshAfterMs` ago, and restamp it once the upstream has it.
 * A 409 (the upstream's copy is newer than this one's timestamp) leaves it for the next read.
 */
const refreshUpstream = async (hash, file) => {
    try {
        if (Date.now() - (await stat(file)).mtimeMs <= refreshAfterMs) {
            return;
        }
        if (await writeUpstream(hash, file)) {
            const now = new Date();
            await utimes(file, now, now);
            console.log(`Refreshed ${hash} upstream`);
        }
    } catch (err) {
        console.error(`Refreshing ${hash} upstream failed`, err);
    }
};

const waitingRefreshes = [];
// Queued or uploading, so reading a result twice uploads it once
const queuedRefreshes = new Set();
const refreshWorkers = new Set();

const runRefreshes = async () => {
    while (waitingRefreshes.length > 0) {
        const { hash, file } = waitingRefreshes.shift();
        await refreshUpstream(hash, file);
        queuedRefreshes.delete(hash);
    }
};

/**
 * Upload a result again in the background, if it is due. Never rejects: `refreshUpstream` logs its failures.
 */
const queueRefresh = (hash, file) => {
    if (queuedRefreshes.has(hash)) {
        return;
    }
    queuedRefreshes.add(hash);
    waitingRefreshes.push({ hash, file });
    if (refreshWorkers.size < maxConcurrentRefreshes) {
        const worker = runRefreshes().finally(() => refreshWorkers.delete(worker));
        refreshWorkers.add(worker);
    }
};

const handle = async (req, res) => {
    // Never reuse connections: Dagger's host service tunnel (CI) doesn't forward the server closing an
    // idle keep-alive connection, so Nx would send its next request into a dead socket and hang forever.
    res.setHeader('connection', 'close');
    const hash = hashPattern.exec(req.url ?? '')?.groups?.hash;
    if (!hash) {
        res.writeHead(404).end();
        return;
    }
    const file = join(cacheDir, `${hash}.tar`);

    try {
        if (req.method === 'GET') {
            if (!(await isFresh(file)) && !(upstream && (await readUpstream(hash, file)))) {
                res.writeHead(404).end();
                return;
            }
            if (maxSizeBytes !== null) {
                await recordRead(file);
            }
            res.writeHead(200, { 'content-type': 'application/octet-stream' });
            await pipeline(createReadStream(file), res);
            if (refreshAfterMs !== null) {
                queueRefresh(hash, file);
            }
        } else if (req.method === 'PUT') {
            if (await isFresh(file)) {
                req.resume();
                res.writeHead(409).end();
                return;
            }
            await writeAtomically(file, req, null);
            // Before responding, so the upload is done by the time Nx finishes (and CI ends the job)
            if (writesUpstream) {
                await writeUpstream(hash, file);
            }
            res.writeHead(200).end();
        } else if (req.method === 'DELETE') {
            const isStored = await isFresh(file);
            await rm(file, { force: true });
            res.writeHead(isStored ? 204 : 404).end();
        } else {
            res.writeHead(405).end();
        }
    } catch (err) {
        console.error(`${req.method} ${hash} failed`, err);
        if (res.headersSent) {
            res.destroy();
        } else {
            res.writeHead(500).end();
        }
    }
};

// A request outlives its connection by a moment, in which a read queues its refresh, so exiting waits for these
const handling = new Set();

const server = createServer((req, res) => {
    const handled = handle(req, res).finally(() => handling.delete(handled));
    handling.add(handled);
});

await sweep();
setInterval(() => {
    sweep().catch(err => console.error('Expiring results failed', err));
}, sweepIntervalMs);

server.listen(port, () => {
    const writing =
        refreshAfterMs === null ? ' (writing to it)' : ' (writing to it, and refreshing results)';
    const tier = upstream ? `, in front of ${upstream}${writesUpstream ? writing : ''}` : '';
    console.log(
        `Nx cache server listening on :${server.address().port}, storing in ${cacheDir}${tier}`
    );
});

const shutdown = () =>
    server.close(async () => {
        await Promise.all(handling);
        if (queuedRefreshes.size > 0) {
            console.log('Finishing refreshes before exiting');
        }
        await Promise.all(refreshWorkers);
        if (skippedUploads > 0) {
            console.error(
                `Writing ${skippedUploads} results upstream failed: skipped while it couldn't be reached`
            );
        }
        process.exit(0);
    });
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
