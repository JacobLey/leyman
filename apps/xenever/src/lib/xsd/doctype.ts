import type { XsdLocation } from '#internal/lib/errors.js';
import { XeneverInvalidSchemaError, XeneverUnsupportedError } from '#internal/lib/errors.js';
import { createLocate } from '#internal/lib/xml/source.js';

/**
 * What may be anywhere in a DOCTYPE's subset or before the DOCTYPE: whitespace, a comment, a processing instruction,
 * the XML declaration and the byte order mark.
 */
const ignorable = /\s+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/vy;

/**
 * A DOCTYPE up to its internal subset or its end. As in the rest, a quoted value may hold any delimiter, and each
 * alternative starts with a different character, so matching is linear.
 */
const opening = /<!DOCTYPE(?:[^"'<>\[]|"[^"]*"|'[^']*')*[>\[]/vy;

/**
 * The end of a DOCTYPE with an internal subset.
 */
const closing = /\]\s*>/vy;

/**
 * A reference to a parameter entity, in whose place the subset goes on with what it holds.
 */
const parameterReference = /%[^;]*;/vy;

/**
 * A declaration in the internal subset, such as `<!ENTITY a "b">`.
 */
const declaration = /<!(?!--)(?:[^"'>]|"[^"]*"|'[^']*')*>/vy;

/**
 * An attribute an `ATTLIST` gives a default value: its name, type and value.
 */
const attributeDefault =
    /\s(?<name>[^\s"'\(\)]+)\s+(?:[A-Z]+|\([^\)]*\))\s+(?:#FIXED\s+)?(?<quote>["'])[\s\S]*?\k<quote>/gv;

/**
 * Matches a sticky pattern at an offset.
 *
 * @param pattern - what to match, sticky
 * @param text - what to match in
 * @param offset - where the match must start
 * @returns the text matched, or `null`
 */
const matchAt = (pattern: RegExp, text: string, offset: number): string | null => {
    pattern.lastIndex = offset;
    return pattern.exec(text)?.[0] ?? null;
};

/**
 * Skips what says nothing.
 *
 * @param text - text of the file
 * @param offset - where to start
 * @returns the offset of the first thing that isn't {@link ignorable}
 */
const skipIgnorable = (text: string, offset: number): number => {
    let index = offset;
    let skipped: string | null;
    do {
        skipped = matchAt(ignorable, text, index);
        index += skipped?.length ?? 0;
    } while (skipped !== null);
    return index;
};

/**
 * Blanks out the DOCTYPE of an XSD, as the schema of XML Signature has, keeping where everything after it is.
 * Nothing it declares is read, and nothing it refers to is fetched, which could only matter for what the file then
 * uses. Each of those fails rather than changing what the schema means: a reference to an entity, which is then not
 * defined; a namespace prefix whose declaration is an attribute's default, which is then not declared; any other
 * default of an attribute; and a reference to a parameter entity, which may hold more declarations. An external
 * subset is ignored, as XML lets a processor that doesn't validate do.
 *
 * Only for XSDs, which are part of the program that reads them. A document's DOCTYPE is always rejected.
 *
 * @param text - text of the file
 * @param filePath - absolute path of the file, for errors
 * @returns the text, with spaces for the DOCTYPE if it has one
 * @throws {XeneverInvalidSchemaError} when the DOCTYPE isn't well-formed
 * @throws {XeneverUnsupportedError} when it gives an attribute a default, or refers to a parameter entity
 */
export const blankDoctype = (text: string, filePath: string): string => {
    const start = skipIgnorable(text, 0);
    if (!text.startsWith('<!DOCTYPE', start)) {
        return text;
    }
    const locationAt = (offset: number): XsdLocation & { readonly path: string } => {
        const { line, column } = createLocate(text)(offset);
        return { filePath, line, column, path: '/' };
    };
    const malformed = (): never => {
        throw new XeneverInvalidSchemaError(
            'Not well-formed XML: The DOCTYPE is not closed, or has something that is not a declaration',
            locationAt(start)
        );
    };

    const opened = matchAt(opening, text, start) ?? malformed();
    let end = start + opened.length;
    if (opened.endsWith('[')) {
        end = skipIgnorable(text, end);
        let closed = matchAt(closing, text, end);
        while (closed === null) {
            const reference = matchAt(parameterReference, text, end);
            if (reference !== null) {
                throw new XeneverUnsupportedError(
                    `The parameter entity reference \`${reference}\` in the DOCTYPE is not supported: nothing a DOCTYPE declares is read`,
                    locationAt(end)
                );
            }
            const declared = matchAt(declaration, text, end) ?? malformed();
            const defaults = declared.startsWith('<!ATTLIST')
                ? declared.matchAll(attributeDefault)
                : [];
            for (const { index, groups } of defaults) {
                const name = groups!.name!;
                if (name !== 'xmlns' && !name.startsWith('xmlns:')) {
                    throw new XeneverUnsupportedError(
                        `The default the DOCTYPE gives the attribute \`${name}\` is not supported: nothing a DOCTYPE declares is read, so write the attribute where it applies`,
                        locationAt(end + index + 1)
                    );
                }
            }
            end = skipIgnorable(text, end + declared.length);
            closed = matchAt(closing, text, end);
        }
        end += closed.length;
    }
    const blank = text.slice(start, end).replaceAll(/[^\n\r]/gv, char => ' '.repeat(char.length));
    return `${text.slice(0, start)}${blank}${text.slice(end)}`;
};
