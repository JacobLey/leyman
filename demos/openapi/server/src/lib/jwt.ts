import type { JWTVerifyGetKey } from 'jose';
import type { Authenticator } from './types.js';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { NotesAuthorizationServerError } from './errors.js';

export interface JwtAuthenticatorOptions {
    /**
     * The authorization server that issues tokens for the API. Its keys are found through OpenID Connect discovery
     * (`/.well-known/openid-configuration`), which every common provider serves.
     */
    readonly issuer: string;
    /**
     * The API's own resource identifier: a token is accepted only when issued for it (`aud`), so a token for another
     * service, even from the same issuer, is not.
     */
    readonly audience: string;
    /**
     * How long each request to the issuer (its discovery document, its keys) may take, its body included, after which
     * it fails (a `500`), so an issuer that never answers can't hold requests forever. 5 seconds by default, as
     * `jose`'s `createRemoteJWKSet` and the Go server's `FetchTimeout`.
     */
    readonly fetchTimeoutMs?: number;
}

/**
 * `JwtAuthenticatorOptions.fetchTimeoutMs`'s default.
 */
const defaultFetchTimeoutMs = 5000;

/**
 * What `jose` throws for a token that's wrong: expired, for another audience or issuer, badly signed, malformed, or
 * signed with a key the issuer doesn't have. Anything else (the keys can't be fetched, say) is about the issuer, not
 * the token.
 */
const tokenErrors = [
    errors.JWTExpired,
    errors.JWTClaimValidationFailed,
    errors.JWSSignatureVerificationFailed,
    errors.JWSInvalid,
    errors.JWTInvalid,
    errors.JOSEAlgNotAllowed,
    errors.JOSENotSupported,
    errors.JWKSNoMatchingKey,
    errors.JWKSMultipleMatchingKeys,
] as const;

/**
 * Whether an error is about the token itself.
 *
 * @param error - From `jwtVerify`
 * @returns `true` for a token that's wrong, `false` for anything else
 */
const isTokenError = (error: unknown): boolean => tokenErrors.some(type => error instanceof type);

/**
 * The issuer's signing keys, from its discovery document.
 *
 * @param issuer - The authorization server
 * @param timeoutMs - How long each request to it may take
 * @returns Its JSON Web Key Set, fetched (and refreshed) as tokens need it
 * @rejects {NotesAuthorizationServerError} When the document is missing, or names another issuer
 */
const discoverKeys = async (issuer: string, timeoutMs: number): Promise<JWTVerifyGetKey> => {
    const response = await fetch(`${issuer.replace(/\/$/v, '')}/.well-known/openid-configuration`, {
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
        throw new NotesAuthorizationServerError(issuer, `discovery answered ${response.status}`);
    }
    const metadata = (await response.json()) as {
        readonly issuer?: unknown;
        readonly jwks_uri?: unknown;
    };
    // A document for another issuer would trust its keys for this one
    if (metadata.issuer !== issuer || typeof metadata.jwks_uri !== 'string') {
        throw new NotesAuthorizationServerError(
            issuer,
            'discovery named another issuer, or no keys'
        );
    }
    return createRemoteJWKSet(new URL(metadata.jwks_uri), { timeoutDuration: timeoutMs });
};

// eslint-disable-next-line jsdoc/require-rejects -- The authenticator it returns rejects, not this function
/**
 * Accepts JWT access tokens (RFC 9068) from an authorization server: signed by one of its keys, issued by it, for
 * this API, not expired, and with every scope the operation needs, as its subject (`sub`), which is a user: a client's
 * own token is refused. The keys are discovered on the first request, and again after a discovery fails or times out.
 * Only a token that's wrong is `invalid`: an issuer that can't be reached or doesn't answer in time (its discovery, or
 * its keys) rejects (a `500`, reported), since it says nothing about the token.
 *
 * @param options - The issuer, and this API's audience
 * @returns Checks a token against an operation's scopes
 */
export const jwtAuthenticator = (options: JwtAuthenticatorOptions): Authenticator => {
    let discovery: Promise<JWTVerifyGetKey> | null = null;
    const keys = async (): Promise<JWTVerifyGetKey> => {
        discovery ??= discoverKeys(options.issuer, options.fetchTimeoutMs ?? defaultFetchTimeoutMs);
        try {
            return await discovery;
        } catch (error) {
            discovery = null;
            throw error;
        }
    };
    return async (token, scopes) => {
        const getKey = await keys();
        let payload: {
            readonly sub?: string;
            readonly scope?: unknown;
            readonly client_id?: unknown;
        };
        try {
            ({ payload } = await jwtVerify(token, getKey, {
                issuer: options.issuer,
                audience: options.audience,
                typ: 'at+jwt',
                // RFC 9068 requires each (https://www.rfc-editor.org/rfc/rfc9068#section-2.2): `sub` says whose notes,
                // `client_id` tells a user's token from a client's own (below), and jose checks `exp` only when it's
                // there, so a token without one would be good forever
                requiredClaims: ['sub', 'client_id', 'exp'],
            }));
        } catch (error) {
            if (isTokenError(error)) {
                return 'invalid';
            }
            throw error;
        }
        const { sub, scope, client_id: clientId } = payload;
        // A client's own token (client credentials: `sub` is its `client_id`, RFC 9068), not a user's
        if (sub === clientId) {
            return 'invalid';
        }
        const granted = new Set(typeof scope === 'string' ? scope.split(' ') : []);
        return scopes.every(needed => granted.has(needed))
            ? { subject: sub! }
            : 'insufficient_scope';
    };
};
