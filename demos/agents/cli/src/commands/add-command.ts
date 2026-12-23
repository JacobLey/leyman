/* eslint-disable @typescript-eslint/no-magic-numbers -- HTTP status codes, as the notes API's spec documents them */
import type { NewNote, OperationResult } from '@leyman/demo-openapi-client';
import type { Notes } from '#internal/lib/notes.js';
import type { Command, NotesCommandInput } from './lib/types.js';
import { randomUUID } from 'node:crypto';
import { text } from 'node:stream/consumers';
import { bind } from 'haywire';
import { NotesCliError } from '#internal/lib/errors.js';
import { connect, refused } from '#internal/lib/notes.js';
import { SessionStore } from '#internal/lib/session.js';
import { printable, printableJson } from '#internal/lib/text.js';
import { commandId } from './lib/types.js';

interface AddCommandExtendedInput extends NotesCommandInput {
    title: string;
    body: string | undefined;
    stdin: boolean | undefined;
}

/**
 * Sends the note, saying what a failure leaves unknown: every answer may have been lost on the way back, after the API
 * added the note. Running the command again sends a new key, so it could add a second.
 *
 * @param notes - The API
 * @param note - To add
 * @returns The API's answer
 * @rejects {NotesCliError} When no answer came, or the login has to be made again
 */
const add = async (notes: Notes, note: NewNote): Promise<OperationResult<'createNote'>> => {
    try {
        return await notes.call('createNote', {
            // So a retry can't add it twice
            header: { 'Idempotency-Key': randomUUID() },
            body: note,
        });
    } catch (error) {
        // The login's own failures: the API let nothing through
        if (error instanceof NotesCliError) {
            throw error;
        }
        throw new NotesCliError(
            `Failed: ${(error as Error).message}. The API may have added the note all the same. Check notes list before adding it again.`,
            { cause: error }
        );
    }
};

/**
 * Adds a note, printing its id. `--stdin` reads the body from stdin (`… | notes add --title T --stdin`), so long or
 * multi-line text needs no quoting. Only when asked: an agent's shell may leave stdin open, and reading it unasked
 * would wait forever.
 */
export const noteAddCommand: Command<AddCommandExtendedInput> = {
    command: 'add',
    describe: 'Add a note, and print its id',
    builder: yargs =>
        yargs.options({
            title: { type: 'string', describe: 'Its title', demandOption: true },
            body: { type: 'string', describe: 'Its body (none unless given)' },
            stdin: {
                type: 'boolean',
                describe: 'Read its body from stdin instead',
                // No default: yargs takes a default as given, and would refuse every `--body`
                conflicts: 'body',
            },
        }),
    handler: async ({ configDir, json, title, body = '', stdin = false }) => {
        const notes = await connect(new SessionStore(configDir));
        const note = { title, body: stdin ? await text(process.stdin) : body };
        const created = await add(notes, note);
        if (created.status === 409) {
            // The first attempt was still running after every retry. It may yet add the note, and running the
            // command again sends a new key, so it could add a second
            throw new NotesCliError(
                'The API is still adding the note, and may yet add it. Check notes list before adding it again.'
            );
        }
        if (created.status !== 201) {
            throw refused(created);
        }
        const { id } = created.body;
        console.log(json ? printableJson({ id }) : printable(id));
    },
};

export const noteAddCommandBinding = bind(commandId).withInstance(cli =>
    cli.command(noteAddCommand)
);
