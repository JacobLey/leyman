// Runs the real server on a free port, with a directory of its own and stand-ins for the hosted cache and GitHub. Its
// clock only moves when a test moves it, so nothing here waits out a limit, or depends on how fast the machine is.
//
// Has no dependencies.
// fork-manifest:when dagger
// CI's `test` job runs it straight from the checkout, because the source Dagger tests leaves out `.devcontainer`.
// fork-manifest:end

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, suite, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
// fork-manifest:when dagger
// eslint-disable-next-line import-x/no-relative-parent-imports -- The scripts are files here, not a package's exports
import { isInDaggerSource } from '../scripts/dagger-source.mjs';
// fork-manifest:end

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const script = path.join(workspaceRoot, '.devcontainer/nx-cache-server.mjs');

// This may run beside a server whose settings are in the environment
const env = Object.fromEntries(
    Object.entries(process.env).filter(
        ([name]) => !/^(?:ACTIONS_ID_TOKEN|NX_CACHE_SERVER)_/v.test(name)
    )
);

// Loaded before the server: stops its `Date` and `setTimeout`, and moves them on by each message's milliseconds
const clockSource = `
    import { mock } from 'node:test';
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
    process.on('message', ms => {
        mock.timers.tick(ms);
        process.send('moved');
    });
`;
const clock = `data:text/javascript,${encodeURIComponent(clockSource)}`;

const secondMs = 1000;
const dayMs = 24 * 60 * 60 * secondMs;
const waitMs = 30 * secondMs;
const pollMs = 10;

const until = async (condition, description) => {
    const deadline = Date.now() + waitMs;
    while (!(await condition())) {
        assert.ok(Date.now() < deadline, `Timed out waiting for ${description()}`);
        await sleep(pollMs);
    }
};

const answer =
    (status, body = '') =>
    res =>
        res.writeHead(status).end(body);

// The line `ci.yml` turns into a warning
const uploadWarning = /^Writing .* upstream failed/v;

const options = {
    // Skipped where the server isn't there to test
    // fork-manifest:when dagger
    skip: isInDaggerSource(workspaceRoot) && 'The source Dagger tests leaves out .devcontainer',
    // fork-manifest:end
};

suite('nx-cache-server', options, () => {
    const cleanups = [];

    afterEach(async () => {
        for (const cleanup of cleanups.splice(0).toReversed()) {
            await cleanup();
        }
    });

    const directoryWith = async (...results) => {
        const directory = await mkdtemp(path.join(tmpdir(), 'nx-cache-server-'));
        cleanups.push(() => rm(directory, { recursive: true, force: true }));
        for (const hash of results) {
            await writeFile(path.join(directory, `${hash}.tar`), hash);
        }
        return directory;
    };

    const launch = (directory, settings) => {
        const child = spawn(process.execPath, ['--import', clock, script], {
            env: {
                ...env,
                NX_CACHE_SERVER_DIR: directory,
                NX_CACHE_SERVER_PORT: '0',
                ...settings,
            },
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        const launched = { child, output: '', done: once(child, 'close') };
        for (const stream of [child.stdout, child.stderr]) {
            stream.on('data', data => {
                launched.output += data;
            });
        }
        cleanups.push(async () => {
            child.kill('SIGKILL');
            await launched.done;
        });
        return launched;
    };

    const listening = /listening on :(?<port>\d+)/v;

    // One that starts when it shouldn't never exits, so this waits for either
    const startOrExit = launched =>
        until(
            () => listening.test(launched.output) || launched.child.exitCode !== null,
            () => `the server to start:\n${launched.output}`
        );

    const start = async (settings, directory) => {
        const cacheDir = directory ?? (await directoryWith());
        const launched = launch(cacheDir, settings);
        const { child, done } = launched;
        await startOrExit(launched);
        const port = listening.exec(launched.output)?.groups.port;
        assert.ok(port, launched.output);
        const request = async (method, hash, body) => {
            const url = `http://127.0.0.1:${port}/v1/cache/${hash}`;
            const response = await fetch(url, {
                method,
                body,
                signal: AbortSignal.timeout(waitMs),
            });
            return { status: response.status, body: await response.text() };
        };
        return {
            request,
            status: async (...args) => {
                const { status } = await request(...args);
                return status;
            },
            moveClock: async ms => {
                const moved = once(child, 'message');
                child.send(ms);
                await moved;
            },
            stop: async () => {
                child.kill('SIGTERM');
                await until(
                    () => child.exitCode !== null,
                    () => `the server to exit:\n${launched.output}`
                );
                await done;
            },
            stored: () => readdir(cacheDir),
            directory: cacheDir,
            output: () => launched.output,
            lines: pattern => launched.output.split('\n').filter(line => pattern.test(line)),
        };
    };

    // `respond` gets each request once its body has arrived, and which one it is, from 1
    const listen = async respond => {
        const requests = [];
        const server = createServer((req, res) => {
            const chunks = [];
            req.on('data', chunk => {
                chunks.push(chunk);
            });
            req.on('end', () => {
                requests.push({
                    method: req.method,
                    hash: path.posix.basename(req.url),
                    authorization: req.headers.authorization,
                    body: Buffer.concat(chunks).toString(),
                });
                respond(res, requests.length);
            });
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const close = async () => {
            if (!server.listening) {
                return;
            }
            server.close();
            server.closeAllConnections();
            await once(server, 'close');
        };
        cleanups.push(close);
        return { requests, close, url: `http://127.0.0.1:${server.address().port}` };
    };

    // Settings that make the server write to the upstream, with a stand-in for GitHub's tokens
    const writingTo = async upstream => {
        const claims = { exp: Math.floor((Date.now() + 365 * dayMs) / secondMs) };
        const payload = Buffer.from(JSON.stringify(claims)).toBase64({ alphabet: 'base64url' });
        const token = `header.${payload}.signature`;
        const issuer = await listen(res => res.end(JSON.stringify({ value: token })));
        return {
            issuer,
            token,
            settings: {
                NX_CACHE_SERVER_UPSTREAM: upstream.url,
                NX_CACHE_SERVER_UPSTREAM_WRITE: 'github-oidc',
                NX_CACHE_SERVER_OIDC_AUDIENCE: 'the-cache',
                ACTIONS_ID_TOKEN_REQUEST_URL: `${issuer.url}/token`,
                ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
            },
        };
    };

    suite('Refuses a number it can not read, before it deletes anything', () => {
        for (const [setting, value] of [
            ['MAX_SIZE_GB', '5GB'],
            ['MAX_SIZE_GB', '-1'],
            ['MAX_SIZE_GB', '0'],
            ['MAX_AGE_DAYS', '7d'],
            ['MAX_AGE_DAYS', '0'],
            ['MAX_AGE_DAYS', 'Infinity'],
            ['REFRESH_AFTER_DAYS', '5 days'],
            ['PORT', 'http'],
        ]) {
            test(`${setting}=${value}`, async () => {
                const directory = await directoryWith('kept');
                const name = `NX_CACHE_SERVER_${setting}`;
                const launched = launch(directory, { [name]: value });

                await startOrExit(launched);
                assert.equal(launched.child.exitCode, 1, launched.output);
                await launched.done;
                assert.match(launched.output, new RegExp(`${name} must be a number`, 'v'));
                assert.ok(launched.output.includes(JSON.stringify(value)), launched.output);
                assert.deepEqual(await readdir(directory), ['kept.tar']);
            });
        }
    });

    test('An empty number is unset, and one can have decimals', async () => {
        const server = await start(
            {
                NX_CACHE_SERVER_MAX_AGE_DAYS: '',
                NX_CACHE_SERVER_MAX_SIZE_GB: '0.5',
                NX_CACHE_SERVER_REFRESH_AFTER_DAYS: '',
            },
            await directoryWith('kept')
        );

        assert.deepEqual(await server.request('GET', 'kept'), { status: 200, body: 'kept' });
    });

    test('Keeps the first result stored for a hash, until it expires', async () => {
        const server = await start({ NX_CACHE_SERVER_MAX_AGE_DAYS: '2' });

        assert.equal(await server.status('GET', 'a'), 404);
        assert.equal(await server.status('PUT', 'a', 'first'), 200);
        assert.equal(await server.status('PUT', 'a', 'second'), 409);
        assert.deepEqual(await server.request('GET', 'a'), { status: 200, body: 'first' });

        await server.moveClock(3 * dayMs);
        assert.equal(await server.status('GET', 'a'), 404);
    });

    test('Deletes one result, and only here', async () => {
        const upstream = await listen(answer(200, 'good'));
        const server = await start({ NX_CACHE_SERVER_UPSTREAM: upstream.url });
        await server.request('PUT', 'wrong', 'bad');
        await server.request('PUT', 'other', 'other');

        assert.equal(await server.status('DELETE', 'wrong'), 204);
        assert.deepEqual(await server.stored(), ['other.tar']);
        assert.deepEqual(upstream.requests, []);
        assert.equal(await server.status('DELETE', 'wrong'), 404);
        assert.deepEqual(await server.request('GET', 'wrong'), { status: 200, body: 'good' });
    });

    suite('Reading from the upstream', () => {
        test('Keeps what it reads', async () => {
            const upstream = await listen(answer(200, 'built'));
            const server = await start({ NX_CACHE_SERVER_UPSTREAM: upstream.url });

            assert.deepEqual(await server.request('GET', 'a'), { status: 200, body: 'built' });
            assert.deepEqual(await server.request('GET', 'a'), { status: 200, body: 'built' });
            assert.equal(upstream.requests.length, 1);
            assert.equal(await readFile(path.join(server.directory, 'a.tar'), 'utf8'), 'built');
        });

        test('Gives up on one that does not answer, then leaves it alone for a minute', async () => {
            let isHanging = true;
            const upstream = await listen(res => {
                if (!isHanging) {
                    res.end('built');
                }
            });
            const server = await start({ NX_CACHE_SERVER_UPSTREAM: upstream.url });
            for (const count of [1, 2, 3]) {
                const read = server.status('GET', 'a');
                await until(
                    () => upstream.requests.length === count,
                    () => `request ${count}:\n${server.output()}`
                );
                await server.moveClock(5 * secondMs);
                assert.equal(await read, 404);
            }
            assert.match(server.output(), /going without it for 60 s/v);
            isHanging = false;

            await server.moveClock(59 * secondMs);
            assert.equal(await server.status('GET', 'a'), 404);
            assert.equal(upstream.requests.length, 3);

            await server.moveClock(secondMs);
            assert.deepEqual(await server.request('GET', 'a'), { status: 200, body: 'built' });
        });

        test('Leaves one alone that refuses connections, but not one that answers with errors', async () => {
            const upstream = await listen(answer(500));
            const server = await start({ NX_CACHE_SERVER_UPSTREAM: upstream.url });
            for (const hash of ['a', 'b', 'c', 'd']) {
                assert.equal(await server.status('GET', hash), 404);
            }
            assert.equal(upstream.requests.length, 4);

            await upstream.close();
            for (const hash of ['a', 'b', 'c', 'd']) {
                assert.equal(await server.status('GET', hash), 404);
            }
            assert.match(server.output(), /going without it for 60 s/v);
            assert.equal(server.lines(/^Reading [a-d] from upstream failed: HTTP 500$/v).length, 4);
            assert.equal(
                server.lines(/^Reading [a-d] from upstream failed .*fetch failed/v).length,
                3
            );
        });

        test('Limits how long the answer takes to start, not the whole of it', async () => {
            let finish;
            const upstream = await listen(res => {
                res.write('first,');
                finish = () => res.end('last');
            });
            const server = await start({ NX_CACHE_SERVER_UPSTREAM: upstream.url });
            const read = server.request('GET', 'a');
            // Some of the body is here, so its headers are
            await until(
                async () => {
                    const [partial] = await server.stored();
                    if (partial === undefined) {
                        return false;
                    }
                    const { size } = await stat(path.join(server.directory, partial));
                    return size > 0;
                },
                () => `the start of the body:\n${server.output()}`
            );
            await server.moveClock(6 * secondMs);
            finish();

            assert.deepEqual(await read, { status: 200, body: 'first,last' });
        });
    });

    suite('Writing to the upstream', () => {
        const cases = {
            'Once, with a token': { respond: answer(200), uploads: 1, warnings: 0 },
            'Again after a server error': {
                respond: (res, count) => answer(count === 1 ? 500 : 200)(res),
                uploads: 2,
                warnings: 0,
            },
            'Again after a broken connection': {
                respond: (res, count) => (count === 1 ? res.destroy() : res.end()),
                uploads: 2,
                warnings: 0,
            },
            'Gives up after a second server error': {
                respond: answer(503, '<html>\n<h1>Down</h1>\n</html>'),
                uploads: 2,
                warnings: 1,
            },
            'Not again after a refusal': { respond: answer(413), uploads: 1, warnings: 1 },
            'Not again when it has the result': { respond: answer(409), uploads: 1, warnings: 0 },
        };
        for (const [name, { respond, uploads, warnings }] of Object.entries(cases)) {
            test(name, async () => {
                const upstream = await listen(respond);
                const { issuer, settings, token } = await writingTo(upstream);
                const server = await start(settings);

                assert.equal(await server.status('PUT', 'a', 'built'), 200);
                assert.deepEqual(
                    upstream.requests,
                    Array.from({ length: uploads }, () => ({
                        method: 'PUT',
                        hash: 'a',
                        authorization: `Bearer ${token}`,
                        body: 'built',
                    }))
                );
                assert.deepEqual(
                    issuer.requests.map(({ hash, authorization }) => [hash, authorization]),
                    [['token?audience=the-cache', 'bearer request-token']]
                );
                assert.deepEqual(await server.request('GET', 'a'), { status: 200, body: 'built' });
                await server.stop();
                assert.equal(server.lines(uploadWarning).length, warnings, server.output());
            });
        }

        test('Says once, on exit, how many uploads it skipped', async () => {
            const upstream = await listen(answer(200));
            const { settings } = await writingTo(upstream);
            const server = await start(settings);
            await upstream.close();
            // Each is sent twice, so the second one's retry is the first upload skipped
            for (const hash of ['a', 'b', 'c', 'd']) {
                assert.equal(await server.status('PUT', hash, 'built'), 200);
            }
            assert.equal(server.lines(uploadWarning).length, 1, server.output());

            await server.stop();
            assert.deepEqual(server.lines(uploadWarning).slice(1), [
                "Writing 3 results upstream failed: skipped while it couldn't be reached",
            ]);
        });

        test('Uploads a result again once it is old, before exiting', async () => {
            const upstream = await listen(answer(200));
            const { settings } = await writingTo(upstream);
            const server = await start({ ...settings, NX_CACHE_SERVER_REFRESH_AFTER_DAYS: '5' });
            await server.request('PUT', 'a', 'built');
            await server.request('GET', 'a');
            await server.moveClock(6 * dayMs);
            await server.request('GET', 'a');

            await server.stop();
            assert.equal(upstream.requests.length, 2, server.output());
            assert.equal(server.lines(/^Refreshed a upstream$/v).length, 1);
        });
    });
});
