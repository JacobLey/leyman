import type { Stats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
    access,
    chmod,
    constants,
    mkdir,
    readlink,
    realpath,
    rename,
    rm,
    stat,
    writeFile,
} from 'node:fs/promises';
import Path from 'node:path';
import { hasCode } from 'unknown-error';

/**
 * What to do to a file: the bytes to give it, or `null` to remove it.
 */
export interface FileChange {
    readonly filePath: string;
    readonly content: Uint8Array | null;
}

/**
 * A change that is ready to be made. Whatever can fail early already has.
 */
interface StagedChange {
    readonly commit: () => Promise<void>;
    /**
     * Path of the temporary file that holds the new content until `commit`, if there is one.
     */
    readonly temporary?: string;
}

const statIfExists = async (filePath: string): Promise<Stats | null> => {
    try {
        return await stat(filePath);
    } catch {
        // It doesn't exist, or creating a file says what is wrong
        return null;
    }
};

/**
 * Follow a symbolic link to the file to write, so the link stays a link.
 *
 * @param filePath - absolute path, which may lead to a file that doesn't exist
 * @returns path that isn't a link
 */
const resolveLinks = async (filePath: string): Promise<string> => {
    if (await statIfExists(filePath)) {
        return realpath(filePath);
    }
    let target: string;
    try {
        target = await readlink(filePath);
    } catch {
        // There is no link either
        return filePath;
    }
    // A link to a file that doesn't exist yet, maybe through another link
    const directory = await realpath(Path.dirname(filePath));
    return resolveLinks(Path.resolve(directory, target));
};

const refusals = ['EACCES', 'EBUSY', 'EPERM', 'EROFS'] as const;

/**
 * Whether the system won't put a new file in place of an existing one, though it may allow writing to that one: its
 * directory is read-only, a container mounts the file by itself, or on Windows another program has it open.
 *
 * @param err - error from creating the temporary file, or from renaming it
 * @returns true if so
 */
const isRefused = (err: unknown): boolean => refusals.some(code => hasCode(err, code));

/**
 * Write a file's content to a temporary file beside it, to be renamed into place.
 *
 * Falls back to writing the file itself where it can't be replaced: something other than a regular file (such as
 * `/dev/stdout`), or an existing file whose replacement is refused (see {@link isRefused}).
 *
 * @param filePath - absolute path
 * @param content - new content
 * @returns change to commit
 * @rejects if the file can't be written, with nothing left behind but its directory
 */
const stageWrite = async (filePath: string, content: Uint8Array): Promise<StagedChange> => {
    await mkdir(Path.dirname(filePath), { recursive: true });
    const target = await resolveLinks(filePath);
    const existing = await statIfExists(target);
    const writeInPlace = async (): Promise<void> => writeFile(target, content);

    if (existing) {
        if (!existing.isFile()) {
            return { commit: writeInPlace };
        }
        // Renaming would replace a file that is marked as read-only
        await access(target, constants.W_OK);
    }

    const temporary = Path.join(Path.dirname(target), `.populate-files-${randomUUID()}.tmp`);
    try {
        await writeFile(temporary, content, { flag: 'wx', mode: existing?.mode });
        if (existing) {
            // The mode it was created with had the umask applied
            await chmod(temporary, existing.mode);
        }
    } catch (err) {
        await rm(temporary, { force: true });
        if (existing && isRefused(err)) {
            return { commit: writeInPlace };
        }
        throw err;
    }
    return {
        commit: async () => {
            try {
                await rename(temporary, target);
            } catch (err) {
                if (!isRefused(err)) {
                    throw err;
                }
                await writeInPlace();
            }
        },
        temporary,
    };
};

const stage = async ({ filePath, content }: FileChange): Promise<StagedChange> =>
    content === null
        ? {
              commit: async () => rm(filePath),
          }
        : stageWrite(filePath, content);

/**
 * Make changes to files, in order.
 *
 * All new content is first written to temporary files beside the files it is for, so running out of space, or a file
 * that can't be written, leaves every file as it was. Each file is then replaced by renaming, so at any time it holds
 * either its old content or its new content, even if the process is killed, and a program reading it never sees part of
 * one. Files keep their mode, and symbolic links stay links.
 *
 * @param changes - files to write or remove
 * @rejects with the first error. If that is from replacing or removing a file, the changes before it were made
 */
export const changeFiles = async (changes: readonly FileChange[]): Promise<void> => {
    const settled = await Promise.allSettled(changes.map(async change => stage(change)));
    const staged = settled.flatMap(result => (result.status === 'fulfilled' ? result.value : []));
    try {
        for (const result of settled) {
            if (result.status === 'rejected') {
                throw result.reason;
            }
        }
        for (const { commit } of staged) {
            await commit();
        }
    } finally {
        await Promise.all(
            staged.map(async ({ temporary }) => {
                if (temporary !== undefined) {
                    await rm(temporary, { force: true });
                }
            })
        );
    }
};
