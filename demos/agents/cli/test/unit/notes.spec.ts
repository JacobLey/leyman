import type { AddressInfo } from 'node:net';
import type { Session } from '@leyman/demo-agents-cli';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { SessionStore } from '@leyman/demo-agents-cli';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { NotesCliError, NotesCliLoginError } from '#internal/lib/errors.js';
import { connect, sessionFetch } from '#internal/lib/notes.js';

/**
 * A store where another command saves a session (a refreshed login, or a new one) while this one waits for the lock,
 * which the CLI's tests can't make happen on demand: its commands are separate processes.
 */
class SavedElsewhereStore extends SessionStore {
    readonly #session: Session;

    public constructor(directory: string, session: Session) {
        super(directory);
        this.#session = session;
    }

    public override async locked<T>(use: () => Promise<T>): Promise<T> {
        return super.locked(async () => {
            await this.save(this.#session);
            return use();
        });
    }
}

/**
 * A store where `notes logout` forgets the login while this command waits for the lock.
 */
class LoggedOutElsewhereStore extends SessionStore {
    public override async locked<T>(use: () => Promise<T>): Promise<T> {
        return super.locked(async () => {
            await this.remove();
            return use();
        });
    }
}

suite('connect', () => {
    const withApi = beforeEach(async () => {
        const directory = await mkdtemp(Path.join(tmpdir(), 'notes-connect-'));
        const tokens: (string | undefined)[] = [];
        // The authorizations the API refuses
        const refused = new Set<string>();
        const server = createServer((request, response) => {
            tokens.push(request.headers.authorization);
            response.setHeader('content-type', 'application/json');
            if (refused.has(request.headers.authorization ?? '')) {
                response.statusCode = 401;
                response.end('{"code":"unauthorized","message":"Refused"}');
                return;
            }
            response.end('{"notes":[]}');
        }).listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as AddressInfo;
        return { directory, server, tokens, refused, api: `http://127.0.0.1:${port}` };
    });
    withApi.afterEach(async ({ directory, server }) => {
        server.close();
        await rm(directory, { recursive: true, force: true });
    });

    withApi.test(
        'Uses the login another command refreshed while it waited, without spending the refresh token',
        async ({ api, directory, tokens }) => {
            const expired: Session = {
                api,
                // Nothing listens here, so refreshing would fail
                issuer: 'http://127.0.0.1:1',
                clientId: 'client',
                loginId: 'login',
                accessToken: 'expired',
                refreshToken: 'refresh',
                expiresAt: 0,
            };
            const store = new SavedElsewhereStore(directory, {
                ...expired,
                accessToken: 'fresh',
                expiresAt: null,
            });
            await store.save(expired);

            const notes = await connect(store);
            await notes.call('listNotes', {});

            expect(tokens).to.deep.equal(['Bearer fresh']);
        }
    );

    withApi.test(
        'Fails as logged out, without bringing the login back, when logged out while it waited',
        async ({ api, directory, tokens }) => {
            const store = new LoggedOutElsewhereStore(directory);
            await store.save({
                api,
                // Nothing listens here, so refreshing would fail differently
                issuer: 'http://127.0.0.1:1',
                clientId: 'client',
                loginId: 'login',
                accessToken: 'expired',
                refreshToken: 'refresh',
                expiresAt: 0,
            });

            const notes = await connect(store);

            await expect(notes.call('listNotes', {})).to.be.rejectedWith(
                NotesCliLoginError,
                'Not logged in. Run notes login --api <url> first.'
            );
            expect(await store.load()).to.equal(null);
            expect(tokens).to.deep.equal([]);
        }
    );

    for (const [name, change] of [
        ['as another user', {}],
        ['to another API', { api: 'http://127.0.0.1:1' }],
    ] as const) {
        withApi.test(
            `Fails, sending no token, when someone logged in ${name} while it waited`,
            async ({ api, directory, tokens }) => {
                const expired: Session = {
                    api,
                    issuer: 'http://127.0.0.1:1',
                    clientId: 'client',
                    loginId: 'login',
                    accessToken: 'expired',
                    refreshToken: 'refresh',
                    expiresAt: 0,
                };
                const other: Session = {
                    ...expired,
                    ...change,
                    loginId: 'other',
                    accessToken: 'other',
                    expiresAt: null,
                };
                const store = new SavedElsewhereStore(directory, other);
                await store.save(expired);

                const notes = await connect(store);

                await expect(notes.call('listNotes', {})).to.be.rejectedWith(
                    NotesCliError,
                    'The login changed while this ran. Run it again to use the new one.'
                );
                expect(tokens).to.deep.equal([]);
                expect(await store.load()).to.deep.equal(other);
            }
        );
    }

    withApi.test(
        'Sends the request again with a refreshed login when the API refuses a token that has not expired',
        async ({ api, directory, refused, tokens }) => {
            const revoked: Session = {
                api,
                // Nothing listens here, so refreshing would fail
                issuer: 'http://127.0.0.1:1',
                clientId: 'client',
                loginId: 'login',
                accessToken: 'revoked',
                refreshToken: 'refresh',
                expiresAt: null,
            };
            const store = new SavedElsewhereStore(directory, {
                ...revoked,
                accessToken: 'fresh',
            });
            await store.save(revoked);
            refused.add('Bearer revoked');

            const notes = await connect(store);
            const result = await notes.call('listNotes', {});

            expect(result.status).to.equal(200);
            expect(tokens).to.deep.equal(['Bearer revoked', 'Bearer fresh']);
        }
    );

    withApi.test(
        'Returns the refusal when there is no refresh token to renew the login with',
        async ({ api, directory, refused, tokens }) => {
            const store = new SessionStore(directory);
            await store.save({
                api,
                issuer: 'http://127.0.0.1:1',
                clientId: 'client',
                loginId: 'login',
                accessToken: 'revoked',
                refreshToken: null,
                expiresAt: null,
            });
            refused.add('Bearer revoked');

            const notes = await connect(store);
            const result = await notes.call('listNotes', {});

            expect(result.status).to.equal(401);
            expect(tokens).to.deep.equal(['Bearer revoked']);
        }
    );

    withApi.test(
        'Returns the refusal of a login it already refreshed, without refreshing again',
        async ({ api, directory, refused, tokens }) => {
            const expired: Session = {
                api,
                // Nothing listens here, so refreshing would fail
                issuer: 'http://127.0.0.1:1',
                clientId: 'client',
                loginId: 'login',
                accessToken: 'expired',
                refreshToken: 'refresh',
                expiresAt: 0,
            };
            const store = new SavedElsewhereStore(directory, {
                ...expired,
                accessToken: 'fresh',
                expiresAt: null,
            });
            await store.save(expired);
            refused.add('Bearer fresh');

            const notes = await connect(store);
            const result = await notes.call('listNotes', {});

            expect(result.status).to.equal(401);
            expect(tokens).to.deep.equal(['Bearer fresh']);
        }
    );

    withApi.test(
        "Sends no token to another origin than the session's API",
        async ({ api: elsewhere, directory, tokens }) => {
            const fetch = sessionFetch(new SessionStore(directory), {
                api: 'http://127.0.0.1:1',
                issuer: 'http://127.0.0.1:1',
                clientId: 'client',
                loginId: 'login',
                accessToken: 'secret',
                refreshToken: null,
                expiresAt: null,
            });

            await fetch(elsewhere);

            expect(tokens).to.deep.equal([undefined]);
        }
    );
});
