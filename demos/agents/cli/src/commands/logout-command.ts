import type { Session } from '#internal/lib/session.js';
import type { Command, NotesCommandInput } from './lib/types.js';
import { bind } from 'haywire';
import { NotesCliError } from '#internal/lib/errors.js';
import { revoke } from '#internal/lib/oauth.js';
import { SessionStore } from '#internal/lib/session.js';
import { printable, printableJson } from '#internal/lib/text.js';
import { commandId } from './lib/types.js';

/**
 * Reads the login to revoke.
 *
 * @param store - Where it is saved
 * @returns The login, or `null` when nobody is logged in
 * @rejects {NotesCliError} When it can't be read, saying what that leaves undone
 */
const load = async (store: SessionStore): Promise<Session | null> => {
    try {
        return await store.load();
    } catch (error) {
        throw new NotesCliError(
            "Logged out here, but the saved login couldn't be read, so it wasn't revoked: it stays good at its authorization server until it expires.",
            { cause: error }
        );
    }
};

/**
 * Logs out: revokes the login at its authorization server (RFC 7009), and forgets it. It's forgotten even when
 * revoking fails, and the failure said.
 */
export const logoutCommand: Command<NotesCommandInput> = {
    command: 'logout',
    describe: 'Log out: revoke the login, and forget it',
    handler: async ({ configDir, json }) => {
        const store = new SessionStore(configDir);
        // Not while another command refreshes: it would save a session after this one forgets it
        const wasRevoked = await store.locked(async () => {
            try {
                const session = await load(store);
                if (session === null) {
                    return false;
                }
                const outcome = await revoke(session);
                if (outcome === 'unsupported') {
                    console.error(
                        printable(
                            `${session.issuer} can't revoke tokens: the login stays good there until it expires.`
                        )
                    );
                }
                return outcome === 'revoked';
            } finally {
                await store.remove();
            }
        });
        console.log(json ? printableJson({ revoked: wasRevoked }) : 'Logged out');
    },
};

export const logoutCommandBinding = bind(commandId).withInstance(cli => cli.command(logoutCommand));
