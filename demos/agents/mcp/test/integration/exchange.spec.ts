import type { ListeningAuthorizationServer } from 'oauth-dev-server';
import { decodeJwt } from 'jose';
import sinon from 'sinon';
import { NotesMcpAuthorizationServerError, tokenExchange } from '@leyman/demo-agents-mcp';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { listenDevAuthorizationServer, userTokens } from 'oauth-dev-server';
import { listen } from '#test/helpers/serve.js';

const mcpResource = 'https://notes-mcp.test';
const apiResource = 'https://notes-api.test';
const agent = { clientId: 'agent', redirectUri: 'http://127.0.0.1:9/callback' };
// Characters Basic authentication must encode (RFC 6749 §2.3.1)
const service = { clientId: 'service', clientSecret: 'p%s+s:w rd' };

/**
 * A user's access token for the MCP server, by the authorization code flow, as an agent gets one.
 *
 * @param server - Where to authorize
 * @param user - Who signs in
 * @returns An access token, issued for the MCP server
 */
const agentToken = async (server: ListeningAuthorizationServer, user: string): Promise<string> => {
    const tokens = await userTokens({
        user,
        issuer: server.issuer,
        clientId: agent.clientId,
        redirectUri: agent.redirectUri,
        resource: mcpResource,
        scope: 'notes:read',
    });
    return tokens.access_token;
};

suite('tokenExchange', () => {
    /**
     * A dev authorization server where the service may exchange tokens for the MCP server, and a user's token for it.
     */
    const withServer = beforeEach(async () => {
        const server = await listenDevAuthorizationServer({
            resources: [
                { url: mcpResource, scopes: ['notes:read', 'notes:write'] },
                { url: apiResource, scopes: ['notes:read', 'notes:write'] },
            ],
            clients: [{ clientId: agent.clientId, redirectUris: ['http://127.0.0.1/callback'] }],
            services: [
                {
                    ...service,
                    scopes: ['notes:read', 'notes:write'],
                    tokenExchange: { subjectAudience: mcpResource },
                },
            ],
            accountId: 'dev-user',
        });
        return {
            server,
            alice: await agentToken(server, 'alice'),
            exchange: tokenExchange({ issuer: server.issuer, resource: apiResource, ...service }),
        };
    });
    withServer.afterEach(async ({ server }) => {
        await server.close();
    });

    withServer.test(
        "Gets a token for the API, as the agent's user, with the server acting",
        async ({ alice, exchange }) => {
            const token = await exchange(alice).token();

            expect(decodeJwt(token)).to.deep.include({
                aud: apiResource,
                sub: 'alice',
                act: { sub: service.clientId },
                scope: 'notes:read',
            });
        }
    );

    withServer.test(
        "Gets each user's own, and shares one per agent token",
        async ({ server, alice, exchange }) => {
            const bob = await agentToken(server, 'bob');

            const [first, second, forBob] = await Promise.all([
                exchange(alice).token(),
                exchange(alice).token(),
                exchange(bob).token(),
            ]);

            expect(second).to.equal(first);
            expect(await exchange(alice).token()).to.equal(first);
            expect(decodeJwt(forBob).sub).to.equal('bob');
        }
    );

    withServer.test('Gets another once one nears expiry', async ({ server, alice, exchange }) => {
        const bob = await agentToken(server, 'bob');
        // Only the clock: requests still run in real time
        const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        try {
            const first = await exchange(alice).token();

            // 40 seconds left (it never outlives the agent's token, so may be a second short of 600): the same token
            clock.tick(560_000);
            expect(await exchange(alice).token()).to.equal(first);

            // Within 30 seconds of expiry: another, and the expired one is dropped along the way
            clock.tick(15_000);
            await exchange(bob).token();
            expect(await exchange(alice).token()).to.not.equal(first);
        } finally {
            clock.restore();
        }
    });

    withServer.test(
        'Renews a refused token once, however many ask at a time',
        async ({ alice, exchange }) => {
            const first = await exchange(alice).token();

            // Another request's credentials for the same agent token renew the same exchange
            const [renewed, again] = await Promise.all([
                exchange(alice).renew(first),
                exchange(alice).renew(first),
            ]);

            expect(renewed).to.not.equal(first);
            expect(again).to.equal(renewed);
            expect(decodeJwt(renewed!)).to.deep.include({ aud: apiResource, sub: 'alice' });
            // A request refused the old token after the renewal gets the renewed one
            expect(await exchange(alice).renew(first)).to.equal(renewed);
            expect(await exchange(alice).token()).to.equal(renewed);
            // Refused the renewed one too: exchanged again
            expect(await exchange(alice).renew(renewed!)).to.not.equal(renewed);
        }
    );

    withServer.test(
        'Rejects, and tries again, when the exchange is refused',
        async ({ server, alice }) => {
            const exchange = tokenExchange({
                issuer: server.issuer,
                resource: apiResource,
                ...service,
                clientSecret: 'wrong',
            });

            await expect(exchange(alice).token()).to.be.rejectedWith(
                NotesMcpAuthorizationServerError,
                "refused to exchange the agent's token (401)"
            );
            await expect(exchange(alice).token()).to.be.rejectedWith(
                NotesMcpAuthorizationServerError
            );
        }
    );

    withServer.test('Rejects a token not issued for the server', async ({ exchange }) => {
        await expect(exchange('forged').token()).to.be.rejectedWith(
            NotesMcpAuthorizationServerError,
            "refused to exchange the agent's token (400)"
        );
    });

    withServer.test(
        'Rejects, and tries again, when there is no discovery document',
        async ({ server, alice }) => {
            const exchange = tokenExchange({
                issuer: `${server.issuer}/nowhere`,
                resource: apiResource,
                ...service,
            });

            await expect(exchange(alice).token()).to.be.rejectedWith(
                NotesMcpAuthorizationServerError,
                'discovery answered 404'
            );
            await expect(exchange(alice).token()).to.be.rejectedWith(
                NotesMcpAuthorizationServerError,
                'discovery answered 404'
            );
        }
    );

    withServer.test('Rejects a discovery document with no token endpoint', async ({ alice }) => {
        // Its keys are enough to verify tokens, not to exchange them
        const issuer = await listen();
        issuer.use(() => Response.json({ issuer: issuer.url, jwks_uri: `${issuer.url}/jwks` }));
        try {
            const exchange = tokenExchange({
                issuer: issuer.url,
                resource: apiResource,
                ...service,
            });

            await expect(exchange(alice).token()).to.be.rejectedWith(
                NotesMcpAuthorizationServerError,
                'discovery named no token_endpoint'
            );
        } finally {
            await issuer.close();
        }
    });

    suite('When the token endpoint answers', () => {
        /**
         * An authorization server whose token endpoint answers each exchange with `body`.
         */
        const withIssuer = beforeEach(async () => {
            const issuer = await listen();
            const exchanges: string[] = [];
            let body: unknown = {};
            issuer.use(async request => {
                const { pathname } = new URL(request.url);
                if (pathname === '/token') {
                    exchanges.push(request.method);
                    return Response.json(body);
                }
                return Response.json({ issuer: issuer.url, token_endpoint: `${issuer.url}/token` });
            });
            return {
                issuer,
                exchanges,
                answer: (next: unknown) => {
                    body = next;
                },
                exchange: tokenExchange({ issuer: issuer.url, resource: apiResource, ...service }),
            };
        });
        withIssuer.afterEach(async ({ issuer }) => {
            await issuer.close();
        });

        withIssuer.test(
            'Uses a token without expires_in only for the requests that waited, never keeping it',
            async ({ exchanges, answer, exchange }) => {
                answer({ access_token: 'unknown-lifetime', token_type: 'Bearer' });

                expect(
                    await Promise.all([exchange('agent').token(), exchange('agent').token()])
                ).to.deep.equal(['unknown-lifetime', 'unknown-lifetime']);
                expect(exchanges).to.have.length(1);

                expect(await exchange('agent').token()).to.equal('unknown-lifetime');
                expect(exchanges).to.have.length(2);
            }
        );

        withIssuer.test(
            'Renews a refused token again when the renewed one nears expiry',
            async ({ exchanges, answer, exchange }) => {
                // Only the clock: requests still run in real time
                const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
                try {
                    answer({ access_token: 'first', expires_in: 60 });
                    expect(await exchange('agent').token()).to.equal('first');
                    answer({ access_token: 'renewed', expires_in: 60 });
                    expect(await exchange('agent').renew('first')).to.equal('renewed');

                    // A request refused the first token, arriving once the renewed one is within 30 seconds of expiry
                    clock.tick(31_000);
                    answer({ access_token: 'again', expires_in: 60 });
                    expect(await exchange('agent').renew('first')).to.equal('again');
                    expect(exchanges).to.have.length(3);
                } finally {
                    clock.restore();
                }
            }
        );

        withIssuer.test(
            'Rejects an answer without an access_token',
            async ({ answer, exchange }) => {
                for (const body of [
                    { expires_in: 60 },
                    { access_token: '', expires_in: 60 },
                    null,
                ]) {
                    answer(body);
                    await expect(exchange('agent').token()).to.be.rejectedWith(
                        NotesMcpAuthorizationServerError,
                        'exchanged the token for no access_token'
                    );
                }
            }
        );

        withIssuer.test(
            'Rejects an expires_in that is not a positive number',
            async ({ answer, exchange }) => {
                for (const expiresIn of [0, -60, '60', null]) {
                    answer({ access_token: 'token', expires_in: expiresIn });
                    await expect(exchange('agent').token()).to.be.rejectedWith(
                        NotesMcpAuthorizationServerError,
                        'exchanged the token with an invalid expires_in'
                    );
                }
            }
        );
    });

    withServer.test(
        'Rejects a discovery document for another issuer',
        async ({ server, alice }) => {
            // Found without the trailing slash, but naming the issuer without it
            const exchange = tokenExchange({
                issuer: `${server.issuer}/`,
                resource: apiResource,
                ...service,
            });

            await expect(exchange(alice).token()).to.be.rejectedWith(
                NotesMcpAuthorizationServerError,
                'named another issuer'
            );
        }
    );
});
