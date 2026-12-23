import type { Note } from '@leyman/demo-openapi-spec/notes.openapi.yaml';

/**
 * A note's place in the list, newest first: its time, then its id, which tells apart notes made at the same moment.
 */
export type Position = Pick<Note, 'createdAt' | 'id'>;

/**
 * Milliseconds since 1970 and a UUID. At most 15 digits, which any `Date` and any `timestamptz` can hold.
 */
const format =
    /^(?<time>\d{1,15})\.(?<id>[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/v;

/**
 * Writes a note's place as a cursor, which the Go server reads too. It isn't signed or encrypted: it says nothing the
 * caller wasn't just sent, and one that's made up only starts the caller's own notes from somewhere else.
 *
 * @param position - The last note of a page
 * @returns A `nextCursor`, as the spec allows
 */
export const encodeCursor = ({ createdAt, id }: Position): string =>
    Buffer.from(`${Temporal.Instant.from(createdAt).epochMilliseconds}.${id}`).toBase64({
        alphabet: 'base64url',
        omitPadding: true,
    });

/**
 * Reads a cursor back.
 *
 * @param cursor - From a request, so anything the spec's pattern allows
 * @returns The place it names, or `null` when no server wrote it
 */
export const decodeCursor = (cursor: string): Position | null => {
    let text: string;
    try {
        text = Buffer.from(Uint8Array.fromBase64(cursor, { alphabet: 'base64url' })).toString();
    } catch {
        return null;
    }
    const { time, id } = format.exec(text)?.groups ?? {};
    return time === undefined || id === undefined
        ? null
        : { createdAt: Temporal.Instant.fromEpochMilliseconds(Number(time)).toString(), id };
};
