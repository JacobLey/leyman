import type { Command, NotesCommandInput } from './lib/types.js';
import { spawn } from 'node:child_process';
import { bind } from 'haywire';
import { browser, defaultApi } from '#internal/lib/environment.js';
import { NotesCliUsageError } from '#internal/lib/errors.js';
import { login, loginWithDevice } from '#internal/lib/oauth.js';
import { SessionStore } from '#internal/lib/session.js';
import { printable, printableJson } from '#internal/lib/text.js';
import { commandId } from './lib/types.js';

interface LoginCommandExtendedInput extends NotesCommandInput {
    api: string;
    clientId: string;
    device: boolean;
    timeout: number;
}

/**
 * Ten minutes: long enough to log in at leisure, short enough that a login nobody finishes doesn't wait for days.
 */
const defaultTimeoutSeconds = 600;

/**
 * A day: longer than any login takes, and well within what a timer can count (24 days).
 */
const maxTimeoutSeconds = 86_400;

/**
 * Sends the user to log in: prints the URL, for whoever runs the CLI to open (an agent can pass it on), and opens it
 * with `$BROWSER` when set.
 *
 * @param url - The authorization URL
 */
const openBrowser = async (url: URL): Promise<void> => {
    console.error(`Log in at: ${url.href}`);
    const command = browser();
    if (command !== null) {
        spawn(command, [url.href], { stdio: 'ignore', detached: true })
            .on('error', () => {
                // The URL is printed, so the user can still open it themselves
            })
            .unref();
    }
};

/**
 * Logs in to the notes API, through its authorization server, and keeps the session for every other command.
 */
export const loginCommand: Command<LoginCommandExtendedInput> = {
    command: 'login',
    describe: 'Log in to the notes API (opens a browser, or with --device, on another device)',
    builder: yargs =>
        yargs.options({
            api: {
                type: 'string',
                describe: 'The notes API URL',
                default: defaultApi(),
                demandOption: defaultApi() === undefined,
            },
            clientId: {
                type: 'string',
                describe: 'The OAuth client id the CLI is registered as',
                default: 'notes-cli',
            },
            device: {
                type: 'boolean',
                describe: 'Log in on another device, with a code: for a machine with no browser',
                default: false,
            },
            timeout: {
                type: 'number',
                describe: 'Seconds to wait for the login',
                default: defaultTimeoutSeconds,
            },
        }) as never,
    handler: async ({ api, clientId, configDir, device, json, timeout }) => {
        // `--timeout soon` is NaN, which is neither
        if (!(timeout > 0 && timeout <= maxTimeoutSeconds)) {
            throw new NotesCliUsageError(
                `--timeout must be a number of seconds, up to ${maxTimeoutSeconds}. Run notes --help for usage.`
            );
        }
        const session = device
            ? await loginWithDevice({
                  api,
                  clientId,
                  // Not opened here: the point is that this machine has no browser
                  show: ({ uri, userCode }) => {
                      console.error(`Log in at: ${printable(uri)}\nCode: ${printable(userCode)}`);
                  },
                  timeoutSeconds: timeout,
              })
            : await login({ api, clientId, openBrowser, timeoutSeconds: timeout });
        const store = new SessionStore(configDir);
        // Not while another command refreshes the login before: it would save that one over this
        await store.locked(async () => store.save(session));
        console.log(
            json ? printableJson({ api: session.api }) : printable(`Logged in to ${session.api}`)
        );
    },
};

export const loginCommandBinding = bind(commandId).withInstance(cli => cli.command(loginCommand));
