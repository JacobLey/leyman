import { SessionStore } from '@leyman/demo-agents-cli';
import { userTokens } from 'oauth-dev-server';

/**
 * Saves a login as `notes login` does, with tokens the dev server issued to the CLI, in this process and without a
 * browser: for tests of what comes after.
 *
 * @param configDir - Where the CLI keeps it
 * @param from - What it's to
 * @param from.api - The API's URL
 * @param from.issuer - The dev server's
 */
export const saveLogin = async (
    configDir: string,
    { api, issuer }: { readonly api: string; readonly issuer: string }
): Promise<void> => {
    const clientId = 'notes-cli';
    const tokens = await userTokens({
        issuer,
        clientId,
        redirectUri: 'http://127.0.0.1:1/callback',
        resource: api,
        scope: 'notes:read notes:write',
    });
    const store = new SessionStore(configDir);
    await store.save({
        api,
        issuer,
        clientId,
        loginId: 'login',
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token!,
        expiresAt: Date.now() + tokens.expires_in * 1000,
    });
};
