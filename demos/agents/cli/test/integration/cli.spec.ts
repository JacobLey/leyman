import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SessionStore } from '@leyman/demo-agents-cli';
import { notes as notesTable } from '@leyman/demo-openapi-server';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { notes, testBrowser } from '#test/helpers/cli.js';
import { listenLeast } from '#test/helpers/least.js';
import { saveLogin } from '#test/helpers/login.js';
import { withStack } from '#test/helpers/stack.js';

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/v;

/**
 * Changes the saved session, as time (or an attacker) would.
 *
 * @param configDir - Where it is
 * @param change - Fields to replace
 * @returns The session before
 */
const editSession = async (
    configDir: string,
    change: Readonly<Record<string, unknown>>
): Promise<Record<string, unknown>> => {
    const file = Path.join(configDir, 'session.json');
    const session = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...session, ...change }));
    return session;
};

const mkdtempConfig = async (): Promise<string> => mkdtemp(Path.join(tmpdir(), 'notes-cli-'));

const readSession = async (configDir: string): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(Path.join(configDir, 'session.json'), 'utf8')) as Record<
        string,
        unknown
    >;

/**
 * The titles `notes list --json` printed.
 *
 * @param stdout - What it printed
 * @returns Each note's
 */
const titles = (stdout: string): string[] =>
    (JSON.parse(stdout) as { notes: { title: string }[] }).notes.map(({ title }) => title);

suite('notes', () => {
    test('--help lists every command', async () => {
        const { stdout } = await notes('/nowhere', ['--help']);

        for (const command of ['login', 'logout', 'list', 'get <id>', 'add']) {
            expect(stdout).to.include(`notes ${command}`);
        }
    });

    test('Says where help is, without a command', async () => {
        const { code, stderr } = await notes('/nowhere', []);

        expect(code).to.equal(2);
        expect(stderr).to.include('Run notes --help for usage.');
    });

    test('Refuses a body both given and read from stdin', async () => {
        const { code, stderr } = await notes('/nowhere', [
            'add',
            '--title',
            'Dolly',
            '--body',
            'A sheep',
            '--stdin',
        ]);

        expect(code).to.equal(2);
        expect(stderr).to.match(/mutually exclusive/v);
    });

    const withStackOnly = withStack();

    test('--version prints its version', async () => {
        const { stdout } = await notes('/nowhere', ['--version']);

        expect(stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
    });

    withStackOnly.test('Says to log in, before logging in', async ({ configDir }) => {
        const { code, stderr } = await notes(configDir, ['list']);

        expect(code).to.equal(3);
        expect(stderr).to.equal('Not logged in. Run notes login --api <url> first.\n');
    });

    withStackOnly.test('Says logged out, before logging in', async ({ configDir }) => {
        const { code, stdout } = await notes(configDir, ['logout']);

        expect(code).to.equal(0);
        expect(stdout).to.equal('Logged out\n');
    });

    withStackOnly.test(
        'Says to log in again when the saved login is not JSON',
        async ({ configDir }) => {
            const file = Path.join(configDir, 'session.json');
            await writeFile(file, '{"api":');

            const { code, stderr } = await notes(configDir, ['list']);

            expect(code).to.equal(3);
            expect(stderr).to.equal(
                `The login saved in ${file} can't be read. Run notes login again.\n`
            );
        }
    );

    suite('login', () => {
        withStackOnly.test('Logs in with the browser in $BROWSER', async ({ api, configDir }) => {
            const { code, stdout, stderr } = await notes(configDir, ['login', '--api', api], {
                env: { BROWSER: testBrowser },
            });

            expect(code).to.equal(0);
            expect(stdout).to.equal(`Logged in to ${api}\n`);
            expect(stderr).to.match(/^Log in at: http:\/\/127\.0\.0\.1:\d+\/auth\?/v);
        });

        withStackOnly.test(
            'Logs in with the URL it prints, opened by hand',
            async ({ api, configDir }) => {
                const { code } = await notes(configDir, ['login', '--api', api, '--json'], {
                    openPrintedUrl: true,
                });

                expect(code).to.equal(0);
            }
        );

        withStackOnly.test('Takes the API from NOTES_API_URL', async ({ api, configDir }) => {
            const { stdout } = await notes(configDir, ['login', '--json'], {
                env: { BROWSER: testBrowser, NOTES_API_URL: api },
            });

            expect(JSON.parse(stdout)).to.deep.equal({ api });
        });

        withStackOnly.test(
            'Keeps the login where only its owner can read it',
            async ({ api, configDir }) => {
                await notes(configDir, ['login', '--api', api], { env: { BROWSER: testBrowser } });

                const { mode } = await stat(Path.join(configDir, 'session.json'));

                // Read and write for its owner, nothing for anyone else
                expect(mode.toString(8).slice(-3)).to.equal('600');
            }
        );

        withStackOnly.test(
            'Prints the URL, when $BROWSER can not be run',
            async ({ api, configDir }) => {
                const { code } = await notes(configDir, ['login', '--api', api], {
                    env: { BROWSER: '/no/such/browser' },
                    openPrintedUrl: true,
                });

                expect(code).to.equal(0);
            }
        );

        withStackOnly.test(
            'Saves the login once no other command holds the lock',
            async ({ api, configDir }) => {
                // A command refreshing the login saves its session before it lets go: after this login's, it would
                // bring the old login back
                const store = new SessionStore(configDir);
                const refreshing = Promise.withResolvers<undefined>();
                const held = store.locked(async () => refreshing.promise);
                const login = notes(configDir, ['login', '--api', api], {
                    env: { BROWSER: testBrowser },
                });

                // Waiting for the lock, it has made one of its own to put in place
                let files: readonly string[] = [];
                while (files.every(name => !name.endsWith('.tmp'))) {
                    expect(await store.load()).to.equal(null);
                    await sleep(10);
                    files = await readdir(configDir);
                }
                expect(await store.load()).to.equal(null);

                refreshing.resolve(undefined);
                await held;
                const { code } = await login;
                expect(code).to.equal(0);
                expect(await store.load()).to.include({ api });
            }
        );

        withStackOnly.test(
            'Gives each login an id, which refreshing it keeps',
            async ({ api, configDir }) => {
                const login = async (): Promise<unknown> => {
                    await notes(configDir, ['login', '--api', api], {
                        env: { BROWSER: testBrowser },
                    });
                    const { loginId } = await readSession(configDir);
                    return loginId;
                };
                const first = await login();
                const second = await login();
                await editSession(configDir, { expiresAt: 0 });
                await notes(configDir, ['list']);
                const { loginId } = await readSession(configDir);

                expect(first).to.match(uuid);
                expect(second).to.match(uuid).and.to.not.equal(first);
                expect(loginId).to.equal(second);
            }
        );

        for (const [variable, path] of [
            ['XDG_CONFIG_HOME', ['notes-demo']],
            ['HOME', ['.config', 'notes-demo']],
        ] as const) {
            withStackOnly.test(
                `Keeps the login under $${variable} by default`,
                async ({ api, configDir }) => {
                    await notes(configDir, ['login', '--api', api], {
                        env: {
                            BROWSER: testBrowser,
                            NOTES_CONFIG_DIR: undefined,
                            XDG_CONFIG_HOME: undefined,
                            [variable]: configDir,
                        },
                    });

                    await stat(Path.join(configDir, ...path, 'session.json'));
                }
            );
        }

        withStackOnly.test(
            "Says what failed when the login can't be read",
            async ({ configDir }) => {
                // A directory where the file should be
                await mkdir(Path.join(configDir, 'session.json'));

                const { code, stderr } = await notes(configDir, ['list']);

                expect(code).to.equal(1);
                expect(stderr).to.match(/^Failed: EISDIR/v);
            }
        );

        withStackOnly.test('Fails when the user denies it', async ({ api, configDir }) => {
            const { code, stderr } = await notes(configDir, ['login', '--api', api], {
                env: {
                    BROWSER: testBrowser,
                    BROWSER_ANSWER: 'error=access_denied&state={state}&iss={iss}',
                },
            });

            expect(code).to.equal(3);
            expect(stderr).to.include('Login failed (access_denied). Run notes login again.');
        });

        withStackOnly.test(
            'Waits on when something else answers, with another state',
            async ({ api, configDir }) => {
                const { code, stdout } = await notes(configDir, ['login', '--api', api], {
                    env: { BROWSER: testBrowser, BROWSER_FORGES_FIRST: 'true' },
                });

                expect(code).to.equal(0);
                expect(stdout).to.equal(`Logged in to ${api}\n`);
            }
        );

        withStackOnly.test(
            'Fails when the answer is from another authorization server',
            async ({ api, configDir }) => {
                const { code, stderr } = await notes(configDir, ['login', '--api', api], {
                    env: {
                        BROWSER: testBrowser,
                        BROWSER_ANSWER: 'code=code&state={state}&iss=https://other.test',
                    },
                });

                expect(code).to.equal(3);
                expect(stderr).to.match(/Login failed \(.*"iss".*\)/v);
            }
        );

        test('Says the login failed, when the code is refused', async () => {
            const least = await listenLeast({
                tokens: () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
            });
            const configDir = await mkdtempConfig();
            try {
                const { code, stderr } = await notes(configDir, ['login', '--api', least.url], {
                    env: { BROWSER: testBrowser },
                });

                expect(code).to.equal(3);
                expect(stderr).to.include('Login failed (invalid_grant). Run notes login again.');
            } finally {
                await least.close();
                await rm(configDir, { recursive: true, force: true });
            }
        });

        for (const timeout of ['soon', '0', '-1', '3000000']) {
            test(`Refuses to wait ${timeout} seconds`, async () => {
                const { code, stderr } = await notes('/nowhere', [
                    'login',
                    '--api',
                    'http://127.0.0.1:1',
                    `--timeout=${timeout}`,
                ]);

                expect(code).to.equal(2);
                expect(stderr).to.include('--timeout must be a number of seconds, up to 86400.');
            });
        }

        withStackOnly.test(
            'Gives up when the browser never comes back',
            async ({ api, configDir }) => {
                const { code, stderr } = await notes(
                    configDir,
                    ['login', '--api', api, '--timeout', '1'],
                    // Opens nothing
                    { env: { BROWSER: 'true' } }
                );

                expect(code).to.equal(3);
                expect(stderr).to.include('Login timed out after 1s. Run notes login again.');
            }
        );

        test('Logs in at a server that says the least it may', async () => {
            const least = await listenLeast();
            const configDir = await mkdtempConfig();
            try {
                const login = await notes(configDir, ['login', '--api', least.url], {
                    env: { BROWSER: testBrowser },
                });
                const listed = await notes(configDir, ['list']);

                expect(login.code).to.equal(0);
                // Found at OpenID Connect's well-known URL, asking for no scope as none are named
                expect(login.stderr).to.include(`Log in at: ${least.url}/authorize?`);
                expect(login.stderr).to.not.include('scope=');
                expect(listed.stdout).to.equal('No notes\n');
                // Used until the API refuses it
                expect(await readSession(configDir)).to.include({
                    expiresAt: null,
                    refreshToken: null,
                });
            } finally {
                await least.close();
                await rm(configDir, { recursive: true, force: true });
            }
        });

        withStackOnly.test(
            'Fails for a URL that is not the API',
            async ({ authorization, configDir }) => {
                const { code, stderr } = await notes(configDir, [
                    'login',
                    '--api',
                    authorization.issuer,
                ]);

                expect(code).to.equal(1);
                expect(stderr).to.include("doesn't say how to log in");
            }
        );
    });

    suite('login --device', () => {
        withStackOnly.test(
            'Logs in on another device, at the URL it prints',
            async ({ api, configDir }) => {
                const login = await notes(configDir, ['login', '--api', api, '--device'], {
                    // Never opened: a device login is for a machine without a browser
                    env: { BROWSER: testBrowser },
                    openPrintedUrl: true,
                });
                const listed = await notes(configDir, ['list']);

                expect(login.code).to.equal(0);
                expect(login.stdout).to.equal(`Logged in to ${api}\n`);
                expect(login.stderr).to.match(
                    /^Log in at: http:\/\/127\.0\.0\.1:\d+\/device\?user_code=(?<code>[A-Z]{4}-[A-Z]{4})\nCode: \k<code>\n$/v
                );
                expect(listed.stdout).to.equal('No notes\n');
                expect(await readSession(configDir))
                    .to.have.property('refreshToken')
                    .that.is.a('string');
            }
        );

        withStackOnly.test(
            'Says the login failed, when the user denies it',
            async ({ api, configDir }) => {
                const { code, stderr } = await notes(
                    configDir,
                    ['login', '--api', api, '--device'],
                    {
                        openPrintedUrl: true,
                        denyDevice: true,
                    }
                );

                expect(code).to.equal(3);
                expect(stderr).to.include('Login failed (access_denied). Run notes login again.\n');
            }
        );

        withStackOnly.test('Gives up when nobody approves in time', async ({ api, configDir }) => {
            const { code, stderr } = await notes(configDir, [
                'login',
                '--api',
                api,
                '--device',
                '--timeout',
                '1',
            ]);

            expect(code).to.equal(3);
            expect(stderr).to.include('Login timed out after 1s. Run notes login again.\n');
        });

        withStackOnly.test(
            'Says the login failed, for a client not allowed it',
            async ({ api, configDir }) => {
                const { code, stderr } = await notes(configDir, [
                    'login',
                    '--api',
                    api,
                    '--device',
                    '--client-id',
                    'no-refresh',
                ]);

                expect(code).to.equal(3);
                expect(stderr).to.equal('Login failed (invalid_request). Run notes login again.\n');
            }
        );

        test('Says when the authorization server can not log in a device', async () => {
            const least = await listenLeast();
            const configDir = await mkdtempConfig();
            try {
                const { code, stderr } = await notes(configDir, [
                    'login',
                    '--api',
                    least.url,
                    '--device',
                ]);

                expect(code).to.equal(1);
                expect(stderr).to.equal(
                    `${least.url} can't log in a device. Run notes login without --device.\n`
                );
            } finally {
                await least.close();
                await rm(configDir, { recursive: true, force: true });
            }
        });
    });

    suite('Logged in', () => {
        // As `notes login` would have left it: the suite above tests that, and it starts two processes
        const withLogin = withStackOnly.beforeEach(async ({ api, authorization, configDir }) => {
            await saveLogin(configDir, { api, issuer: authorization.issuer });
        });

        withLogin.test('Adds, lists and gets notes', async ({ configDir }) => {
            const added = await notes(configDir, ['add', '--title', 'Dolly', '--body', 'A sheep']);
            const id = added.stdout.trim();
            const listed = await notes(configDir, ['list']);
            const got = await notes(configDir, ['get', id]);

            expect(id).to.match(uuid);
            expect(listed.stdout).to.match(new RegExp(String.raw`^${id}  \S+  Dolly\n$`, 'v'));
            expect(got.stdout).to.equal('Dolly\n\nA sheep\n');
        });

        withLogin.test('Prints JSON when asked', async ({ configDir }) => {
            const added = await notes(configDir, ['add', '--title', 'Dolly', '--json']);
            const { id } = JSON.parse(added.stdout) as { readonly id: string };
            const listed = await notes(configDir, ['list', '--json']);
            const got = await notes(configDir, ['get', id, '--json']);

            expect(JSON.parse(listed.stdout))
                .to.have.property('notes')
                .with.length(1)
                .and.to.have.nested.property('[0].id', id);
            expect(JSON.parse(got.stdout)).to.include({ id, title: 'Dolly', body: '' });
        });

        withLogin.test('Reads a body from stdin when asked', async ({ configDir, db }) => {
            await notes(configDir, ['add', '--title', 'Dolly', '--stdin'], {
                input: 'A sheep\nCloned',
            });

            const [row] = await db.select().from(notesTable);
            expect(row).to.include({ body: 'A sheep\nCloned' });
        });

        withLogin.test('Lists only titles containing --q, up to --limit', async ({ configDir }) => {
            for (const title of ['Sheep 1', 'Goat', 'Sheep 2', 'Sheep 3']) {
                await notes(configDir, ['add', '--title', title]);
            }

            const { stdout } = await notes(configDir, [
                'list',
                '--q',
                'sheep',
                '--limit',
                '2',
                '--json',
            ]);

            expect(titles(stdout)).to.deep.equal(['Sheep 3', 'Sheep 2']);
        });

        withLogin.test(
            'Goes on from --cursor, which a list with more to it says',
            async ({ configDir, db }) => {
                await db.insert(notesTable).values(
                    ['One', 'Two', 'Three'].map(title => ({
                        title,
                        owner: 'dev-user',
                        body: '',
                    }))
                );

                const first = await notes(configDir, ['list', '--limit', '2']);
                const cursor = /^There are more: add --cursor (?<cursor>\S+)\n$/v.exec(first.stderr)
                    ?.groups?.cursor;
                const last = await notes(configDir, ['list', '--limit', '2', '--cursor', cursor!]);
                const json = await notes(configDir, ['list', '--limit', '2', '--json']);

                expect(first.stdout.trimEnd().split('\n')).to.have.length(2);
                expect(last.stdout).to.match(/^\S+ {2}\S+ {2}One\n$/v);
                expect(last.stderr).to.equal('');
                expect(JSON.parse(json.stdout)).to.include({ nextCursor: cursor });
                expect(json.stderr).to.equal('');
            }
        );

        withLogin.test('Prints control characters escaped', async ({ configDir }) => {
            const added = await notes(configDir, [
                'add',
                '--title',
                'Red\u{1B}[31m\nline',
                '--body',
                'One\n\tTwo\rThree',
            ]);
            const id = added.stdout.trim();

            const listed = await notes(configDir, ['list']);
            const got = await notes(configDir, ['get', id]);
            const json = await notes(configDir, ['get', id, '--json']);

            expect(listed.stdout).to.equal(
                `${listed.stdout.slice(0, 64)}Red\\u001b[31m\\u000aline\n`
            );
            // A body keeps its lines and tabs
            expect(got.stdout).to.equal('Red\\u001b[31m\\u000aline\n\nOne\n\tTwo\\u000dThree\n');
            expect(JSON.parse(json.stdout)).to.include({ title: 'Red\u{1B}[31m\nline' });
        });

        withLogin.test('Shows each user only their own notes', async ({ api, configDir }) => {
            const bobDir = await mkdtempConfig();
            try {
                // Both users at once, as they would be
                await Promise.all([
                    notes(configDir, ['add', '--title', 'Dolly']),
                    (async () => {
                        await notes(bobDir, ['login', '--api', api], {
                            env: { BROWSER: testBrowser, BROWSER_USER: 'bob' },
                        });
                        await notes(bobDir, ['add', '--title', 'Polly']);
                    })(),
                ]);

                const [mine, bobs] = await Promise.all([
                    notes(configDir, ['list', '--json']),
                    notes(bobDir, ['list', '--json']),
                ]);

                expect(titles(mine.stdout)).to.deep.equal(['Dolly']);
                expect(titles(bobs.stdout)).to.deep.equal(['Polly']);
            } finally {
                await rm(bobDir, { recursive: true, force: true });
            }
        });

        withLogin.test('Says when there are no notes', async ({ configDir }) => {
            const { stdout } = await notes(configDir, ['list']);

            expect(stdout).to.equal('No notes\n');
        });

        withLogin.test('Says how to find an id that exists', async ({ configDir }) => {
            const { code, stderr } = await notes(configDir, [
                'get',
                '00000000-0000-4000-8000-000000000000',
            ]);

            expect(code).to.equal(1);
            expect(stderr).to.equal(
                'No note has the id 00000000-0000-4000-8000-000000000000. notes list shows the ids there are.\n'
            );
        });

        withLogin.test("Says why the API refused what it's given", async ({ configDir }) => {
            const added = await notes(configDir, ['add', '--title', '']);
            const got = await notes(configDir, ['get', 'dolly']);
            const listed = await notes(configDir, ['list', '--limit', '0']);

            for (const { code, stderr } of [added, got, listed]) {
                expect(code).to.equal(1);
                expect(stderr).to.match(/^The API refused it: /v);
            }
        });

        withLogin.test(
            'Adds one note when a gateway fails after the API added it, getting it again on the retry',
            async ({ app, configDir, db, served }) => {
                const statuses: number[] = [];
                served.use(async request => {
                    const response = await app.fetch(request);
                    statuses.push(response.status);
                    // The API added it, and the gateway in front of it failed to pass the answer on
                    return statuses.length === 1
                        ? new Response('Bad gateway', { status: 502 })
                        : response;
                });

                const { code, stdout } = await notes(configDir, ['add', '--title', 'Dolly']);

                const rows = await db.select().from(notesTable);
                expect(code).to.equal(0);
                expect(statuses).to.deep.equal([201, 201]);
                expect(rows.map(({ id }) => id)).to.deep.equal([stdout.trim()]);
            }
        );

        withLogin.test(
            'Adds one note when a gateway fails while the API is still adding it, the API holding the retry until then',
            async ({ app, configDir, db, pool, served }) => {
                // The first attempt reached the note's INSERT, so it claimed the Idempotency-Key
                const firstAdding = Promise.withResolvers<undefined>();
                // The retry's claim found the key running, with its own fingerprint, so the API waits on the first
                const retryHeld = Promise.withResolvers<undefined>();
                // The pool both the handlers and the idempotency store query through: holds the note's INSERT until
                // the retry is held, and sees the store read the running key
                const query = pool.query.bind(pool) as (
                    config: string | { readonly text: string },
                    values?: readonly unknown[]
                ) => Promise<{ readonly rows: readonly { readonly status?: unknown }[] }>;
                pool.query = (async (
                    config: string | { readonly text: string },
                    values?: readonly unknown[]
                ) => {
                    const text = typeof config === 'string' ? config : config.text;
                    if (text.startsWith('insert into "notes"')) {
                        firstAdding.resolve(undefined);
                        await retryHeld.promise;
                    }
                    const result = await query(config, values);
                    if (
                        text.startsWith('SELECT fingerprint, status') &&
                        result.rows[0]?.status === null
                    ) {
                        retryHeld.resolve(undefined);
                    }
                    return result;
                }) as unknown as typeof pool.query;

                let first: Promise<Response> | undefined;
                const retries: { status: number; replayed: string | null }[] = [];
                served.use(async request => {
                    if (request.method !== 'POST') {
                        return app.fetch(request);
                    }
                    if (first === undefined) {
                        first = app.fetch(request) as Promise<Response>;
                        // The API is adding it, and the gateway in front of it gives up
                        await firstAdding.promise;
                        return new Response('Bad gateway', { status: 502 });
                    }
                    const response = await app.fetch(request);
                    retries.push({
                        status: response.status,
                        replayed: response.headers.get('idempotent-replayed'),
                    });
                    return response;
                });

                const { code, stdout } = await notes(configDir, ['add', '--title', 'Dolly']);

                const rows = await db.select().from(notesTable);
                const firstResponse = await first!;
                expect(code).to.equal(0);
                expect(firstResponse.status).to.equal(201);
                expect(retries).to.deep.equal([{ status: 201, replayed: 'true' }]);
                expect(rows.map(({ id }) => id)).to.deep.equal([stdout.trim()]);
            }
        );

        withLogin.test(
            'Says to check the list when the API is still adding the note after every retry',
            async ({ app, configDir, served }) => {
                let attempts = 0;
                served.use(async request => {
                    if (request.method !== 'POST') {
                        return app.fetch(request);
                    }
                    attempts++;
                    return Response.json(
                        {
                            code: 'idempotency_key_in_use',
                            message:
                                'A request with this Idempotency-Key is still running: retry later',
                        },
                        { status: 409 }
                    );
                });

                const { code, stderr } = await notes(configDir, ['add', '--title', 'Dolly']);

                expect(code).to.equal(1);
                expect(attempts).to.equal(3);
                expect(stderr).to.equal(
                    'The API is still adding the note, and may yet add it. Check notes list before adding it again.\n'
                );
            }
        );

        for (const [name, answer] of [
            ['a gateway fails after the API added it', new Response(null, { status: 502 })],
            ['the connection is lost after the API added it', null],
        ] as const) {
            withLogin.test(
                `Says the note may be there, when every time ${name}`,
                async ({ app, configDir, db, served }) => {
                    served.use(async request => {
                        await app.fetch(request);
                        return answer;
                    });

                    const { code, stderr } = await notes(configDir, ['add', '--title', 'Dolly']);

                    expect(code).to.equal(1);
                    expect(stderr).to.match(
                        /^Failed: .+ The API may have added the note all the same\. Check notes list before adding it again\.\n$/v
                    );
                    expect(await db.select().from(notesTable)).to.have.length(1);
                }
            );
        }

        withLogin.test(
            'Says only to log in again when the login ends before the note is sent',
            async ({ configDir, db }) => {
                await editSession(configDir, { expiresAt: 0, refreshToken: 'gone' });

                const { code, stderr } = await notes(configDir, ['add', '--title', 'Dolly']);

                expect(code).to.equal(3);
                expect(stderr).to.equal(
                    'The login has expired, and refreshing it was refused (invalid_grant). Run notes login again.\n'
                );
                expect(await db.select().from(notesTable)).to.have.length(0);
            }
        );

        withLogin.test(
            'Prints what the API says escaped, in an error too',
            async ({ configDir, served }) => {
                served.use(() =>
                    Response.json({ code: 'no', message: 'No\u{1B}[2J\u{202E}' }, { status: 400 })
                );

                const { stderr } = await notes(configDir, ['list']);

                expect(stderr).to.equal('The API refused it: No\\u001b[2J\\u202e\n');
            }
        );

        withLogin.test('Refreshes an expired login', async ({ configDir }) => {
            const session = await editSession(configDir, { expiresAt: 0 });

            const { code } = await notes(configDir, ['list']);

            expect(code).to.equal(0);
            const refreshed = await readSession(configDir);
            expect(refreshed.accessToken).to.not.equal(session.accessToken);
            expect(refreshed.expiresAt).to.be.above(Date.now());
        });

        withLogin.test(
            'Refreshes once for commands run at once, and keeps the login',
            async ({ configDir }) => {
                await editSession(configDir, { expiresAt: 0 });

                // Each spending the same refresh token would revoke the login
                const runs = await Promise.all(
                    Array.from({ length: 4 }, async () => notes(configDir, ['list']))
                );
                await editSession(configDir, { expiresAt: 0 });
                const after = await notes(configDir, ['list']);

                expect(runs.map(({ code }) => code)).to.deep.equal([0, 0, 0, 0]);
                expect(after.code).to.equal(0);
                expect(await readdir(configDir)).to.deep.equal(['session.json']);
            }
        );

        withLogin.test(
            'Refreshes, and tries again, once the API refuses the token',
            async ({ configDir }) => {
                await editSession(configDir, { accessToken: 'forged' });

                const { code } = await notes(configDir, ['list']);

                expect(code).to.equal(0);
                const { accessToken } = await readSession(configDir);
                expect(accessToken).to.not.equal('forged');
            }
        );

        withLogin.test(
            'Refreshes at the issuer it logged in at, and says when that fails',
            async ({ configDir }) => {
                // Nothing listens there: the API would still name the dev server
                await editSession(configDir, { expiresAt: 0, issuer: 'http://127.0.0.1:1' });

                const { code, stderr } = await notes(configDir, ['list']);

                expect(code).to.equal(1);
                expect(stderr).to.match(
                    /^Failed to refresh the login at http:\/\/127\.0\.0\.1:1 \(/v
                );
            }
        );

        withLogin.test(
            'Makes a login others can read owner-only, when it is saved again',
            async ({ configDir }) => {
                await editSession(configDir, { expiresAt: 0 });
                await chmod(Path.join(configDir, 'session.json'), 0o644);
                await chmod(configDir, 0o755);

                await notes(configDir, ['list']);

                const [file, directory] = await Promise.all([
                    stat(Path.join(configDir, 'session.json')),
                    stat(configDir),
                ]);
                expect(file.mode.toString(8).slice(-3)).to.equal('600');
                expect(directory.mode.toString(8).slice(-3)).to.equal('700');
            }
        );

        for (const [name, change] of [
            ['without a refresh token', { refreshToken: null }],
            ['whose refresh is refused', { refreshToken: 'forged' }],
        ] as const) {
            withLogin.test(
                `Says to log in again, for an expired login ${name}`,
                async ({ configDir }) => {
                    await editSession(configDir, { expiresAt: 0, ...change });

                    const { code, stderr } = await notes(configDir, ['list']);

                    expect(code).to.equal(3);
                    expect(stderr).to.match(
                        /^The login has expired, .*Run notes login again\.\n$/v
                    );
                }
            );
        }

        withStackOnly.test(
            'Keeps no refresh token from a server that issues none',
            async ({ api, configDir }) => {
                await notes(configDir, ['login', '--api', api, '--client-id', 'no-refresh'], {
                    env: { BROWSER: testBrowser },
                });

                const { refreshToken } = await readSession(configDir);
                expect(refreshToken).to.equal(null);
            }
        );

        withLogin.test(
            'Says to log in again when the API refuses a token that can not be refreshed',
            async ({ configDir }) => {
                await editSession(configDir, { accessToken: 'forged', refreshToken: null });

                const { code, stderr } = await notes(configDir, ['list']);

                expect(code).to.equal(3);
                expect(stderr).to.match(
                    /^The API refused the login \(.*\)\. Run notes login again\.\n$/v
                );
            }
        );

        withLogin.test('Says what failed when the API is down', async ({ configDir, served }) => {
            await served.close();

            const { code, stderr } = await notes(configDir, ['list']);

            expect(code).to.equal(1);
            expect(stderr).to.equal(
                `Failed: Request failed due to a network error: GET ${served.url}/notes?limit=10\n`
            );
        });

        suite('logout', () => {
            withLogin.test('Logs out', async ({ configDir }) => {
                const loggedOut = await notes(configDir, ['logout']);
                const listed = await notes(configDir, ['list']);

                expect(loggedOut).to.deep.equal({ code: 0, stdout: 'Logged out\n', stderr: '' });
                expect(listed.stderr).to.equal(
                    'Not logged in. Run notes login --api <url> first.\n'
                );
            });

            withLogin.test('Says whether it revoked the login, as JSON', async ({ configDir }) => {
                const loggedOut = await notes(configDir, ['logout', '--json']);
                const again = await notes(configDir, ['logout', '--json']);

                expect(JSON.parse(loggedOut.stdout)).to.deep.equal({ revoked: true });
                expect(JSON.parse(again.stdout)).to.deep.equal({ revoked: false });
            });

            withStackOnly.test(
                'Forgets a login it can not read, and says it was not revoked',
                async ({ configDir }) => {
                    await writeFile(Path.join(configDir, 'session.json'), '');

                    const { code, stderr } = await notes(configDir, ['logout']);

                    expect(code).to.equal(1);
                    expect(stderr).to.match(/^Logged out here, but .+ wasn't revoked/v);
                    expect(await readdir(configDir)).to.deep.equal([]);
                }
            );

            withLogin.test(
                'Revokes the login, so a copy of it is no good',
                async ({ configDir }) => {
                    const copy = await readSession(configDir);

                    await notes(configDir, ['logout']);
                    // Put back, as someone who copied the file would
                    await writeFile(
                        Path.join(configDir, 'session.json'),
                        JSON.stringify({ ...copy, expiresAt: 0 })
                    );
                    const { code, stderr } = await notes(configDir, ['list']);

                    expect(code).to.equal(3);
                    expect(stderr).to.include('refreshing it was refused (invalid_grant)');
                }
            );

            withLogin.test(
                'Forgets the login, and says so, when it can not be revoked',
                async ({ configDir }) => {
                    // Nothing listens on port 1
                    await editSession(configDir, { issuer: 'http://127.0.0.1:1' });

                    const loggedOut = await notes(configDir, ['logout']);
                    const listed = await notes(configDir, ['list']);

                    expect(loggedOut.code).to.equal(1);
                    expect(loggedOut.stderr).to.match(
                        /^Logged out here, but http:\/\/127\.0\.0\.1:1 did not revoke the login \(.+\): it stays good there until it expires\.\n$/v
                    );
                    expect(listed.code).to.equal(3);
                }
            );

            withLogin.test('Logs out of a login with no refresh token', async ({ configDir }) => {
                // Its access token can't be revoked, so there's nothing to tell the server
                await editSession(configDir, { refreshToken: null });

                const { code, stdout, stderr } = await notes(configDir, ['logout']);

                expect(code).to.equal(0);
                expect(stdout).to.equal('Logged out\n');
                expect(stderr).to.equal('');
            });

            withLogin.test('Says why the revocation was refused', async ({ configDir }) => {
                await editSession(configDir, { clientId: 'unknown' });

                const { code, stderr } = await notes(configDir, ['logout']);

                expect(code).to.equal(1);
                expect(stderr).to.include('did not revoke the login (invalid_client)');
            });

            test('Says when the server can not revoke tokens', async () => {
                const least = await listenLeast();
                const configDir = await mkdtempConfig();
                try {
                    await notes(configDir, ['login', '--api', least.url], {
                        env: { BROWSER: testBrowser },
                    });
                    // As if it had issued one
                    await editSession(configDir, { refreshToken: 'refresh-token' });

                    const { code, stdout, stderr } = await notes(configDir, ['logout']);

                    expect(code).to.equal(0);
                    expect(stdout).to.equal('Logged out\n');
                    expect(stderr).to.equal(
                        `${least.url} can't revoke tokens: the login stays good there until it expires.\n`
                    );
                } finally {
                    await least.close();
                    await rm(configDir, { recursive: true, force: true });
                }
            });
        });
    });
});
