<div style="text-align:center">

# oauth-dev-server

A local OAuth 2.1 authorization server for tests, built on oidc-provider with a dev login, that issues audience-bound JWT access tokens through the real flow.

</div>

Testing an OAuth client, or a resource server that accepts OAuth tokens, usually means either a hosted identity provider (with an account to set up, and the network) or a mock server. Mocks issue a token for any client and request, so a client that gets the flow wrong still passes.

`oauth-dev-server` runs a real authorization server ([oidc-provider](https://github.com/panva/node-oidc-provider)) locally, with a fake user. Tests of a client or a resource server go through the same OAuth flow they would in production, and only the login page is skipped.

It is as strict as a real provider. Clients, redirect URIs, resources and scopes are registered up front, PKCE is required, and every token is for one resource (`aud`), so a client that gets the flow wrong fails here as it would in production.

It supports the grants a native app, a website or a service uses: authorization code with PKCE, refresh, client credentials, device authorization (RFC 8628) and token exchange (RFC 8693), along with revocation. Access tokens are JWTs (RFC 9068), signed with a key generated at startup, and a resource server verifies them against the server's JWKS as it would any provider's.

It can play the user too. `userTokens` signs a user in and returns their tokens in one call, while `followAuthorization` and `approveDevice` act as the browser for a client under test, signing in as any account. For MCP, `oauth-dev-server/mcp` has an `OAuthClientProvider` that does the same for the SDK's client.

Since it approves every login, `listenDevAuthorizationServer` refuses to listen anywhere but this machine (loopback, `localhost`, or a name under it such as `app.localhost`) unless told otherwise.

It is private for now, so depend on it from the workspace (`"oauth-dev-server": "workspace:^"`). It works with any test runner, since it is plain functions and a server to close.

## Contents

- [Example](#example)
- [API](#api)
  - [listenDevAuthorizationServer](#listendevauthorizationserveroptions)
  - [createDevAuthorizationServer](#createdevauthorizationserveroptions)
  - [userTokens](#usertokensoptions)
  - [followAuthorization](#followauthorizationauthorizationurl-redirecturi-options)
  - [approveDevice](#approvedeviceverificationuri-options)
  - [DevOAuthClientProvider (MCP)](#devoauthclientprovider-mcp)
  - [Errors](#errors)
- [Clients](#clients)
- [Serving it in an app](#serving-it-in-an-app)
- [What's real](#whats-real)
- [What's fake](#whats-fake)
- [Replacing it](#replacing-it)
- [Notes on oidc-provider](#notes-on-oidc-provider)
- [Not covered](#not-covered)
- [Compared to alternatives](#compared-to-alternatives)

## Example

<!-- twoslash
// The authorization request of the client under test
declare const authorizationUrl: URL;
// The `verification_uri_complete` of a device authorization response
declare const verificationUriComplete: string;
-->

```ts
import { approveDevice, followAuthorization, listenDevAuthorizationServer, userTokens } from 'oauth-dev-server';

const server = await listenDevAuthorizationServer({
    // Who accepts its tokens, and with which scopes
    resources: [{ url: 'http://127.0.0.1:3000', scopes: ['files:read', 'files:write'] }],
    // A native app (CLI, agent): public, PKCE, refresh tokens, loopback redirect on any port
    // and, with `deviceAuthorization`, the device grant for a machine with no browser
    clients: [
        {
            clientId: 'files-cli',
            redirectUris: ['http://127.0.0.1/callback'],
            deviceAuthorization: true,
        },
    ],
    // A service: client credentials as itself, and (being a resource itself) token exchange as a user
    services: [
        {
            clientId: 'files-gateway',
            clientSecret: 'secret',
            scopes: ['files:read'],
            tokenExchange: { subjectAudience: 'http://127.0.0.1:3001' },
        },
    ],
    // A login signs in as this account, unless it names another (`login_hint`)
    accountId: 'dev-user',
});

server.issuer; // http://127.0.0.1:<port>, also where its metadata is

// Testing a resource server: a user's token for it, in one call
const { access_token } = await userTokens({
    issuer: server.issuer,
    clientId: 'files-cli',
    redirectUri: 'http://127.0.0.1:8123/callback',
    resource: 'http://127.0.0.1:3000',
    scope: 'files:read',
    user: 'alice',
});

// Testing a client: play the user's browser for its authorization request, and get the redirect back to it
const callback = await followAuthorization(authorizationUrl, 'http://127.0.0.1:8123/callback');
callback.searchParams.get('code');

// Or the user approving a device login on another device, at the URL the device shows
await approveDevice(verificationUriComplete);

await server.close();
```

## API

### `listenDevAuthorizationServer(options)`

Starts a server on `node:http`, its issuer being wherever it listens.

**Returns** `Promise<ListeningAuthorizationServer>`: `{ issuer, close }`. `close()` stops listening and ends open connections.

**Rejects** with `DevAuthorizationServerNotLocalError` when `hostname` isn't this machine, before listening.

#### Options

Those of [`createDevAuthorizationServer`](#createdevauthorizationserveroptions) but `issuer`, plus:

| Option     | Type     | Default       | Description                                                                                                                                                                              |
| ---------- | -------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `port`     | `number` | `0`           | Port to listen on. `0` is any free port.                                                                                                                                                 |
| `hostname` | `string` | `'127.0.0.1'` | Where to listen: `127.0.0.1`, `[::1]`, `localhost` or a name under it, unless `dangerouslyAllowNonLocal`. An IPv6 address may be given without brackets; the issuer has them either way. |

### `createDevAuthorizationServer(options)`

Builds the server as a `node:http` listener, for a server you already have.

It checks only that the issuer names this machine, not where your server listens: that's up to you, and a bare `server.listen(port)` binds every interface, where other machines can reach it and get tokens. Prefer `listenDevAuthorizationServer`, which refuses to listen anywhere but this machine.

**Returns** `Promise<DevAuthorizationServer>`: `{ issuer, listener }`.

**Rejects** with `DevAuthorizationServerNotLocalError` when the issuer isn't this machine, and with `DevAuthorizationServerOptionsError` when the options can't work, such as a client id used twice, a redirect URI that isn't one, or a `subjectAudience` that isn't in `resources`.

#### Options

| Option                     | Type               | Default | Description                                                                                                                                                                             |
| -------------------------- | ------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issuer`                   | `string`           | —       | Required. Where it's served: its metadata, endpoints and every token's `iss` derive from it. It may have a path, see [Serving it in an app](#serving-it-in-an-app).                     |
| `resources`                | `ResourceServer[]` | —       | Required. `{ url, scopes }`: each server that accepts its tokens (RFC 8707), and every scope it understands. `url` is the `resource` a client asks for, and the `aud` of tokens for it. |
| `clients`                  | `PublicClient[]`   | —       | Required. Native apps, see [Clients](#clients).                                                                                                                                         |
| `services`                 | `ServiceClient[]`  | —       | Required. Confidential clients, see [Clients](#clients).                                                                                                                                |
| `webClients`               | `WebClient[]`      | `[]`    | Websites signing their users in, see [Clients](#clients).                                                                                                                               |
| `proxy`                    | `boolean`          | `false` | Served behind a reverse proxy that terminates TLS: trust its `X-Forwarded-Proto` and `X-Forwarded-Host` headers for the URLs it builds and its cookies.                                 |
| `accountId`                | `string`           | —       | Required. The account a login signs in as, unless the authorization request names another (`login_hint`).                                                                               |
| `accessTokenTtl`           | `number`           | `600`   | How long an access token lasts, in seconds.                                                                                                                                             |
| `deviceInterval`           | `number`           | `5`     | Seconds a device waits between polls (the device authorization response's `interval`). `1` makes tests quicker.                                                                         |
| `dangerouslyAllowNonLocal` | `boolean`          | `false` | Serve at an issuer other machines can reach. Anyone who can reach it gets tokens: only in an isolated network.                                                                          |

### `userTokens(options)`

Signs a user in through the whole authorization code flow with PKCE, as a native app would, with the dev login playing the user. For a test that needs a user's token (of a resource server, say) without testing how a client gets one.

| Option        | Type                  | Default     | Description                                                                                                           |
| ------------- | --------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| `issuer`      | `string`              | —           | Required. The server's issuer.                                                                                        |
| `clientId`    | `string`              | —           | Required. A registered public client.                                                                                 |
| `redirectUri` | `string`              | —           | Required. One of the client's redirect URIs; a loopback one may name any port.                                        |
| `resource`    | `string`              | —           | Required. A registered resource's URL: the token's `aud`.                                                             |
| `scope`       | `string`              | —           | Required. Space-separated scopes. At least one: `openid` alone gets a token for the resource with none of its scopes. |
| `user`        | `string`              | `accountId` | Who signs in (`login_hint`). Without it, whoever `cookies` are signed in as, or else `accountId`.                     |
| `cookies`     | `Map<string, string>` | a new jar   | As for `followAuthorization`.                                                                                         |

**Returns** `Promise<UserTokens>`: the token endpoint's response, `{ access_token, token_type, expires_in, scope?, refresh_token? }` (a refresh token unless the client opted out).

**Rejects** with `DevAuthorizationFlowError` when the authorization is refused (no scope the resource has, say) or the token request is.

### `followAuthorization(authorizationUrl, redirectUri, options?)`

Plays the user's browser for an authorization request: follows the server's redirects, keeping its cookies, through the dev login and consent, until it redirects to the client's redirect URI. That redirect isn't fetched.

| Parameter          | Type                  | Default   | Description                                                                                                                                                                                                                                                                              |
| ------------------ | --------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authorizationUrl` | `string \| URL`       | —         | Required. Where the client sends the user, with its `client_id`, PKCE challenge and `resource`.                                                                                                                                                                                          |
| `redirectUri`      | `string \| URL`       | —         | Required. The client's redirect URI. Only its origin and path are compared.                                                                                                                                                                                                              |
| `options.cookies`  | `Map<string, string>` | a new jar | The browser's cookies, kept like a browser profile: a second authorization resumes the session (no login) and extends its grant, as when a client steps up to more scopes. One that asks for another user (`login_hint`) signs in as that user instead. Updated as the server sets them. |

**Returns** `Promise<URL>`: the redirect, with `code`, `state` and `iss` (or `error`) in its query.

**Rejects** with `DevAuthorizationFlowError` when the server answers anything but a redirect (an unknown client or redirect URI), or redirects more than 10 times.

### `approveDevice(verificationUri, options?)`

Plays the user on another device for the device authorization grant: opens the `verification_uri_complete` the device shows, posts the code, confirms it's the one shown, and signs in. The device's next poll gets its tokens.

| Parameter         | Type                  | Default   | Description                                                                |
| ----------------- | --------------------- | --------- | -------------------------------------------------------------------------- |
| `verificationUri` | `string \| URL`       | —         | Required. The device authorization response's `verification_uri_complete`. |
| `options.deny`    | `boolean`             | `false`   | Say the code isn't the one shown: the device is refused (`access_denied`). |
| `options.cookies` | `Map<string, string>` | a new jar | As for `followAuthorization`.                                              |

**Returns** `Promise<void>`

**Rejects** with `DevAuthorizationFlowError` when the server refuses the code, shows no form, or doesn't finish.

### `DevOAuthClientProvider` (MCP)

```ts
import { DevOAuthClientProvider } from 'oauth-dev-server/mcp';
```

An `OAuthClientProvider` for the [MCP TypeScript SDK](https://www.npmjs.com/package/@modelcontextprotocol/client)'s client, to test an MCP server's authorization end to end: the `401`, discovery (RFC 9728), PKCE, the token, and stepping up to more scopes. It's a public client registered with the dev server, keeping its tokens in memory. When the SDK sends the user to authorize, it plays them with `followAuthorization` and keeps the redirect back for you to finish the authorization with.

Needs `@modelcontextprotocol/client` (an optional peer dependency: the main entry point doesn't).

<!-- twoslash
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { DevOAuthClientProvider } from 'oauth-dev-server/mcp';
declare const mcpServerUrl: string;
-->

```ts
const provider = new DevOAuthClientProvider({
    clientId: 'files-cli',
    redirectUri: 'http://127.0.0.1:8123/callback',
    user: 'alice',
});
const url = new URL(mcpServerUrl);
const client = new Client({ name: 'test', version: '1.0.0' });
let transport = new StreamableHTTPClientTransport(url, { authProvider: provider });

try {
    await client.connect(transport);
} catch (error) {
    // The SDK stops at the redirect, as a host would wait for the user to come back from the browser
    const callback = error instanceof UnauthorizedError ? provider.takeCallback() : null;
    if (!callback) {
        throw error;
    }
    await transport.finishAuth(callback);
    // Connect again, with the tokens the provider now has
    await client.close();
    transport = new StreamableHTTPClientTransport(url, { authProvider: provider });
    await client.connect(transport);
}
```

The same applies when a tool call needs more scopes (`403 insufficient_scope`): the SDK authorizes again, and the provider's cookies resume the session, so it's the same user, with the grant extended.

| Option        | Type                  | Default     | Description                                                                                          |
| ------------- | --------------------- | ----------- | ---------------------------------------------------------------------------------------------------- |
| `clientId`    | `string`              | —           | Required. A registered public client.                                                                |
| `redirectUri` | `string`              | —           | Required. One of its redirect URIs; a loopback one may name any port. Nothing needs to listen there. |
| `user`        | `string`              | `accountId` | Who signs in (`login_hint`). Without it, whoever `cookies` are signed in as, or else `accountId`.    |
| `cookies`     | `Map<string, string>` | a new jar   | The browser's cookies, kept across the provider's authorizations.                                    |

| Member           | Description                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `takeCallback()` | The redirect back from the last authorization (`code`, `state`, `iss`, or `error`), to pass to `transport.finishAuth`. Clears it; `null` when none is waiting. |
| `authorizations` | Every authorization URL the SDK sent the user to, in order: one per login or step-up, to check the scopes and `resource` asked for.                            |
| `tokens()`       | The tokens the SDK saved.                                                                                                                                      |

### Errors

Every error extends `DevAuthorizationError`. The types `ListenOptions`, `ListeningAuthorizationServer`, `DevAuthorizationServerOptions`, `DevAuthorizationServer`, `ResourceServer`, `PublicClient`, `ServiceClient`, `WebClient`, `UserTokensOptions`, `DevOAuthClientProviderOptions`, `UserTokens`, `FollowAuthorizationOptions` and `ApproveDeviceOptions` are exported too.

| Error                                 | When                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `DevAuthorizationServerNotLocalError` | It would serve where other machines can reach it. Has `hostname`.                                      |
| `DevAuthorizationServerOptionsError`  | The server's options can't work. The message names the client or resource.                             |
| `DevAuthorizationFlowError`           | `userTokens`, `followAuthorization` or `approveDevice` didn't finish. Has `url`, the last URL fetched. |

## Clients

|                    | Public client (`clients`)                                                                       | Web client (`webClients`)                                    | Service (`services`)                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| For                | A CLI, a desktop agent: runs on the user's machine, so it can't keep a secret                   | A website's server signing its users in (OpenID Connect)     | A server calling another server as itself                                        |
| Options            | `clientId`, `redirectUris`, `refreshTokens?`, `deviceAuthorization?`                            | `clientId`, `clientSecret`, `redirectUris`                   | `clientId`, `clientSecret`, `scopes`, `tokenExchange?`                           |
| Grant              | Authorization code + PKCE, then refresh token; device authorization, with `deviceAuthorization` | Authorization code + PKCE, no refresh token                  | Client credentials; token exchange, with `tokenExchange`                         |
| Authenticates with | Nothing (PKCE protects the code)                                                                | Its secret (HTTP Basic)                                      | Its secret (HTTP Basic)                                                          |
| Redirect           | Loopback, any port (RFC 8252): `http://127.0.0.1/callback` matches every port                   | Exactly as registered                                        | None                                                                             |
| Token's subject    | The user who logged in                                                                          | The user who logged in (the ID token's `sub`, with `openid`) | The client itself (`sub` is its `client_id`, RFC 9068); the user, when exchanged |

A public client may opt out of refresh tokens (`refreshTokens: false`): its login then lasts as long as one access token. It may opt in to the device grant (`deviceAuthorization: true`). That is off by default because a device code can be phished (someone starts a login, and asks you to approve their code), so a client should have it only when it runs where there's no browser.

A service's `scopes` are the most it may be granted. `tokenExchange: { subjectAudience }` lets it trade a user's token issued for `subjectAudience` (the service itself, as a resource) for one for another resource, as that user.

A resource server should tell a service's own token from a user's. Both have a `sub`, and a service's is its `client_id`.

## Serving it in an app

A website that signs its users in usually has one origin in development, and the login has to live somewhere on it. `createDevAuthorizationServer`'s listener can be mounted under a path of a server you already have, such as `https://app.localhost/idp`. Give that as the issuer, take the path off each request's `url` before passing it on, and keep the whole path in its `originalUrl`, as Express's `app.use('/idp', ...)` does. Every URL it builds (its metadata, the login's redirects) then stays under the path.

When a reverse proxy terminates TLS in front of it (a local Caddy, say), set `proxy`. The URLs it builds are then the proxy's (`https://...`), and its cookies are `Secure`. Leave it off otherwise, since anyone can send those headers.

A name under `localhost` (`app.localhost`) counts as this machine. It always resolves to loopback (RFC 6761), so it's served without `dangerouslyAllowNonLocal`.

## What's real

- Discovery, with metadata at `/.well-known/oauth-authorization-server` (RFC 8414) and `/.well-known/openid-configuration`.
- The authorization code flow with PKCE, S256 only, required for every client. It's the only `response_type` the metadata offers.
- Resource indicators (RFC 8707). A client sends the server a token is for in the authorization and the token request. There is no default audience, so no token is valid everywhere.
- JWT access tokens (RFC 9068, `typ: at+jwt`), with `aud`, `scope` and `client_id`, signed with an ES256 key generated at startup. A resource server verifies them against the issuer's JWKS, without calling back.
- `iss` in authorization responses (RFC 9207), so a client can tell which server answered.
- Refresh tokens for native apps, and the client credentials grant for services.
- The device authorization grant (RFC 8628), for native apps that opt in. The user approves at `/device` on another device, confirming the code the device shows, and the response sets the poll `interval`.
- Token exchange (RFC 8693), for a service that is itself a resource. It trades a user's token issued for it for one for a resource it calls, as the same user (`sub`), with `act` identifying the service (§4.1). The new token has at most the scopes the user granted, the resource understands and the service may have. It doesn't outlive the token it came from, and is signed like every other token, so a resource server can't tell them apart. A token issued for anything but the service itself is refused (`invalid_request`, §2.2.2).
- Revocation (RFC 7009) of refresh tokens. Revoking one revokes the grant it came from, and every refresh token issued under it, and a client can revoke only its own. Access tokens can't be revoked (`unsupported_token_type`), because they're JWTs that resource servers check without calling back, so a revoked login's access tokens stay good until they expire.
- Scopes per resource. A token carries only scopes its resource understands, and a service's token only those the service is registered for (asking for more is `invalid_scope`).

## What's fake

- There's no login page. The interaction route signs in as the account given in the authorization request (`login_hint`), or else `accountId`, and grants what was asked for. A browser already signed in as someone else is signed in again, as the account asked for, and the first account's tokens stay good. Signing in as any account is what tests of per-user data need, and it is why the server must never be reachable from other machines.
- Everything is stored in memory, and dropped once it expires. Restarting the server loses every grant and refresh token.
- A login (its session, grant and refresh tokens) lasts a day, and has 10 minutes to finish (an interaction, or approving a device's code). An access token or ID token lasts `accessTokenTtl`.
- The keys and the cookie secret are generated at startup.
- The device pages (enter the code, confirm it, done) are plain HTML, with a sentence and a form each.

## Replacing it

A client or resource server tested against it depends on nothing here but URLs and standards: an issuer, its metadata, and the JWTs it signs. Moving to Keycloak or a hosted provider means registering the same clients, resources and scopes there and pointing the issuer at it, as long as the provider issues what the verifier expects. Not every provider does by default:

- RFC 9068 access tokens (`typ: at+jwt`), with `scope` as a space-separated string, and `client_id`. Keycloak sends `typ: JWT` unless a client opts in, Entra and Okta put scopes in `scp`, and Keycloak puts the client in `azp` on users' tokens.
- Token exchange (RFC 8693), with the target named by `resource`. Keycloak 26.2+ supports it, but takes the target as `audience`, Okta supports it, and Entra has its own on-behalf-of flow instead.
- Resource indicators (RFC 8707), so that `aud` is the server the token is for. They are experimental in Keycloak 26.x. Elsewhere `aud` comes from configured audience mappers, and client credentials may ignore `resource`.
- Discovery at `/.well-known/openid-configuration` appended to the issuer, and the authorization server's metadata.
- Loopback redirects on any port (RFC 8252) for native clients, which providers support unevenly.
- A service's own token told apart from a user's by its `sub` being its `client_id` (see [Clients](#clients)). Keycloak gives a service account a user id of its own as `sub`, so its tokens would pass for a user's, and a resource server there needs another way to tell them apart.

## Notes on oidc-provider

Building it on oidc-provider ran into a few things worth knowing for anyone configuring it themselves:

- It signs ID tokens with RS256 by default, and refuses a client when the only key is ES256, so `clientDefaults.id_token_signed_response_alg` has to say ES256.
- Its interaction route is Koa middleware. Answering there (`provider.use`) rather than in front of its listener means an error (an expired interaction, a missing cookie) is rendered the way oidc-provider renders its own, e.g. a 400.
- Signing in as another account while a browser has a session makes it log the first one out, on a page with a form that posts itself, and that revokes the first account's refresh tokens. So this server's login takes the browser's session cookie away first.
- It reads a static client's metadata when a request first names the client, so a mistake there isn't an error at startup. `provider.Client.find(id)` for each client makes it one.
- Client credentials asking for a scope the client isn't registered for fails (`invalid_scope`), where the authorization code flow drops the scopes a resource doesn't understand.
- A token from client credentials has a `sub`, which is the client's id (RFC 9068).
- It has no token exchange, but it can register custom grants (`registerGrantType`). It authenticates the client, checks that the client is allowed the grant, and resolves `resource` (refusing one it doesn't know) before the handler runs. A grant type the client isn't allowed is `unauthorized_client`, as RFC 6749 says.
- Its JWT access tokens can't be minted outside a grant it runs, so exchanged tokens are signed with `jose` and the same key, with the claims it would give (`typ: at+jwt`, `iss`, `sub`, `aud`, `client_id`, `scope`, `jti`).
- Its device authorization response has no `interval`, which means 5 seconds to a client, so this server adds one. And `verification_uri_complete` doesn't skip the code. It opens a form with the code filled in, which posts itself (a browser's script does it), and then asks the user to confirm.
- It logs a notice or warning for each default you should change: the in-memory adapter, every artifact's `ttl`, `clientBasedCORS` and `renderError`, and each page of a feature left enabled (RP-initiated logout is, by default). Setting them, and disabling what isn't used, keeps it quiet.
- Client ID Metadata Documents need an `https` client id, which a local test can't serve, so clients here are pre-registered.

## Not covered

- A login page, consent screen, accounts, or any user store.
- Logging out (RP-initiated logout): a login lasts until it expires, or its refresh token is revoked.
- Persistence (a database adapter), key rotation, and several instances.
- Dynamic Client Registration and Client ID Metadata Documents.
- Token introspection, and so revoking access tokens.
- DPoP (sender-constrained tokens).

## Compared to alternatives

- [oauth2-mock-server](https://www.npmjs.com/package/oauth2-mock-server) (Node.js) and [navikt's mock-oauth2-server](https://github.com/navikt/mock-oauth2-server) (JVM, or a container) are lenient by design. They issue tokens for any client and request, and let a test shape the tokens. That is good for testing a resource server's checks, but a client that gets the flow wrong still passes. oauth-dev-server makes the opposite trade, with a real provider's checks and less control over what it signs.
- Keycloak in a container is the real thing, but it has its own configuration to keep in step, and a JVM to start (see [Replacing it](#replacing-it)).
