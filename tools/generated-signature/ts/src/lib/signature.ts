import type { CommentOptions, CommentStyle } from './comment-style.js';
import type { ConflictSides } from './conflict.js';
import { createHash } from 'node:crypto';
import { renderComment, resolveCommentStyle } from './comment-style.js';
import { splitConflicts } from './conflict.js';
import { GeneratedSignatureMalformedError } from './errors.js';
import { replaceBodies, scanSections } from './sections.js';

/**
 * @import { GeneratedSignatureCommentStyleError } from './errors.js'
 */

const VERSION = '1';
const HASH_LENGTH = 32;
const PLACEHOLDER = '0'.repeat(HASH_LENGTH);
// Kept as separate pieces so this source file never contains a full token itself.
const TOKEN_NAME = '@generated-signature';
const tokenPattern = new RegExp(
    String.raw`${TOKEN_NAME} v(?<version>\d+):(?<hash>[\da-f]{${HASH_LENGTH}})`,
    'gv'
);
const DEFAULT_MESSAGE = 'Generated file. Do not edit outside of manual sections.';

const renderToken = (hash: string): string => `${TOKEN_NAME} v${VERSION}:${hash}`;

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;

/**
 * Find the text's only signature token.
 *
 * @param text - file content
 * @returns hash of the token, or `null` if the text has none
 * @throws {GeneratedSignatureMalformedError} if the text has more than one token, or one of another version
 */
const findHash = (text: string): string | null => {
    const [first, second] = text.matchAll(tokenPattern);
    if (!first) {
        return null;
    }
    if (second) {
        throw new GeneratedSignatureMalformedError({
            reason: 'duplicate-signature',
            line: lineOf(text, second.index),
            detail: `signature already defined at line ${lineOf(text, first.index)}`,
        });
    }
    const { version = '', hash = '' } = first.groups!;
    if (version !== VERSION) {
        throw new GeneratedSignatureMalformedError({
            reason: 'unsupported-version',
            line: lineOf(text, first.index),
            detail: `v${version} is not supported, expected v${VERSION}`,
        });
    }
    return hash;
};

/**
 * Hash everything except the signature itself and the bodies of manual sections.
 * Line endings are normalized first, so a checkout with `core.autocrlf` still verifies.
 *
 * @param text - file content containing exactly one token
 * @returns hash to embed in the token
 */
const computeHash = (text: string): string => {
    const withPlaceholder = text
        .replaceAll('\r\n', '\n')
        .replaceAll(tokenPattern, () => renderToken(PLACEHOLDER));
    const hashable = replaceBodies(withPlaceholder, scanSections(withPlaceholder), () => '');
    return createHash('sha256').update(hashable).digest('hex').slice(0, HASH_LENGTH);
};

export type SignOptions = CommentOptions & {
    /**
     * Text after the token in an inserted signature line.
     */
    readonly message?: string;
};

/**
 * An unsigned signature token, for generators that place it themselves (e.g. inside their own
 * header comment). `sign()` fills in its hash.
 *
 * @returns token with a placeholder hash
 */
export const signatureToken = (): string => renderToken(PLACEHOLDER);

const byteOrderMark = '\u{FEFF}';

/**
 * Text without the byte order mark it may start with, which most programs that read a file (ESLint, `TextDecoder`) drop.
 *
 * @param text - file content
 * @returns text
 */
const withoutMark = (text: string): string =>
    text.startsWith(byteOrderMark) ? text.slice(byteOrderMark.length) : text;

/**
 * What only has its meaning at the start of a file, in the order it may come. Each either matches at the start of what
 * is left, or is not there.
 *
 * @param style - comment syntax of the file
 * @returns patterns, which match up to the end of a line
 */
const preamblePatterns = (style: CommentStyle): readonly RegExp[] => [
    // Shebang, XML declaration, CSS charset
    /^(?:#!|<\?xml|@charset )[^\n]*(?:\n|$)/v,
    // Dockerfile parser directives, which any other comment ends:
    // https://docs.docker.com/reference/dockerfile/#parser-directives
    ...(style.start === '#' ? [/^(?:#[\t ]*(?:check|escape|syntax)[\t ]*=[^\n]*(?:\n|$))+/iv] : []),
    // Markdown front matter
    ...(style.start === '<!--' || style.start === '{/*'
        ? [/^---\r?\n(?:[^\n]*\n)*?---\r?(?:\n|$)/v]
        : []),
];

/**
 * Insert the signature line at the top of the file, after anything that must stay first.
 *
 * @param text - file content without a token
 * @param options - comment syntax and message to render the line with
 * @returns text with an (unsigned) token line
 */
const insertHeader = (text: string, options: SignOptions): string => {
    const style = resolveCommentStyle(options);
    const lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    const header =
        renderComment(style, `${signatureToken()} ${options.message ?? DEFAULT_MESSAGE}`) +
        lineBreak;

    let rest = withoutMark(text);
    for (const pattern of preamblePatterns(style)) {
        rest = rest.slice(pattern.exec(rest)?.[0].length ?? 0);
    }
    const preamble = text.slice(0, text.length - rest.length);
    const isLineOpen = !['', byteOrderMark].includes(preamble) && !preamble.endsWith('\n');
    return preamble + (isLineOpen ? lineBreak : '') + header + rest;
};

/**
 * Sign a generated file.
 *
 * If the text already contains a signature token (e.g. a previous signature, or one the
 * generator placed itself), its hash is replaced. Otherwise a signature line is inserted at the
 * top of the file, using the comment syntax from `options`, after anything that must stay first,
 * like a shebang or front matter.
 *
 * @param text - generated file content
 * @param options - comment syntax and message, required only if the text has no token yet
 * @returns signed text
 * @throws {GeneratedSignatureMalformedError} if the token or manual sections are malformed
 * @throws {GeneratedSignatureCommentStyleError} if a line must be inserted for an unknown file type
 */
export const sign = (text: string, options?: SignOptions): string => {
    let withToken = text;
    if (findHash(text) === null) {
        if (!options) {
            throw new TypeError('Text has no signature token, provide `comment` or `filePath`');
        }
        withToken = insertHeader(text, options);
    }
    const hash = computeHash(withoutMark(withToken));
    return withToken.replaceAll(tokenPattern, () => renderToken(hash));
};

export type VerifyResult =
    | {
          /**
           * The file has no signature token.
           */
          readonly status: 'unsigned';
      }
    | {
          /**
           * The token's hash does not match, so content outside manual sections was edited.
           */
          readonly status: 'invalid';
      }
    | {
          readonly status: 'malformed';
          readonly error: GeneratedSignatureMalformedError;
      }
    | {
          readonly status: 'valid';
      };

/**
 * Check a file's signature, without looking for merge conflicts outside of its manual sections.
 *
 * @param text - file content
 * @returns verification status
 */
export const checkSignature = (text: string): VerifyResult => {
    try {
        const hash = findHash(text.replaceAll('\r\n', '\n'));
        if (hash === null) {
            return { status: 'unsigned' };
        }
        // A generator may also have counted the mark in its hash
        const isValid = computeHash(withoutMark(text)) === hash || computeHash(text) === hash;
        return { status: isValid ? 'valid' : 'invalid' };
    } catch (err) {
        // Reading the token and sections only throws malformed errors.
        return { status: 'malformed', error: err as GeneratedSignatureMalformedError };
    }
};

/**
 * Whether both sides of a merge conflict were signed, so everything outside of their manual sections was generated.
 *
 * What merged cleanly is in both sides, so with a signature each, usually neither matches its own any more. When they
 * have the same one, at most one side generated the file since, and that one still matches it.
 *
 * @param sides - of the conflict
 * @returns false if a side has no signature, or one that can't be read, or neither matches the one they share
 */
const areSidesSigned = ({ ours, theirs }: ConflictSides): boolean => {
    try {
        const [ourHash, theirHash] = [findHash(ours), findHash(theirs)];
        if (ourHash === null || theirHash === null) {
            return false;
        }
        return (
            ourHash !== theirHash ||
            [ours, theirs].some(side => checkSignature(side).status === 'valid')
        );
    } catch {
        return false;
    }
};

/**
 * Check a file's signature. Only needs the file itself, not the generator that wrote it.
 *
 * Does not check that the file is up to date with its generator's inputs.
 *
 * A merge conflict between two signed versions of the file is `malformed`, with reason `merge-conflict`. With a version
 * that isn't signed, someone may have written it, so that is an edit like any other.
 *
 * @param text - file content
 * @returns verification status
 */
export const verify = (text: string): VerifyResult => {
    const result = checkSignature(text);
    if (result.status === 'valid' || result.status === 'unsigned') {
        return result;
    }
    const conflict = splitConflicts(text);
    if (conflict === null) {
        return result;
    }

    const isInSection = result.status === 'malformed' && result.error.reason === 'merge-conflict';
    if (!areSidesSigned(conflict)) {
        return isInSection ? { status: 'invalid' } : result;
    }
    return isInSection
        ? result
        : {
              status: 'malformed',
              error: new GeneratedSignatureMalformedError({
                  reason: 'merge-conflict',
                  line: conflict.line,
                  detail: 'the file has an unresolved merge conflict',
              }),
          };
};
