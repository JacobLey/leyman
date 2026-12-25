import type { CommentOptions } from './comment-style.js';
import type { ManualSection } from './sections.js';
import { renderComment, resolveCommentStyle } from './comment-style.js';
import { splitConflicts } from './conflict.js';
import { GeneratedSignatureMalformedError, GeneratedSignatureSectionIdError } from './errors.js';
import { isValidSectionId, replaceBodies, scanSections } from './sections.js';
import { checkSignature } from './signature.js';

/**
 * Find the manual sections in a file.
 *
 * @param text - file content
 * @returns sections by id, in file order
 * @throws {GeneratedSignatureMalformedError} if markers are unbalanced, nested or duplicated, or a section has a merge
 * conflict
 */
export const parseSections = (text: string): ReadonlyMap<string, ManualSection> =>
    new Map(
        scanSections(text).map(({ id, body, startLine, endLine }) => [
            id,
            { id, body, startLine, endLine },
        ])
    );

export interface MergeResult {
    /**
     * Generated text, with each section body taken from the existing file when it has a section
     * with the same id.
     */
    readonly text: string;
    /**
     * Ids of sections in the existing file that the generated text no longer has, and whose
     * body isn't blank. Dropping them would lose someone's edits.
     */
    readonly orphans: readonly string[];
    /**
     * Ids of sections that differ between the two sides of a merge conflict in the existing file. `text` has their
     * generated body, as taking either side would lose the edits of the other: writing it loses both.
     */
    readonly conflicts: readonly string[];
}

/**
 * Bodies of a file's sections, on each side of its merge conflicts.
 *
 * @param text - file content
 * @returns different bodies by section id: more than one when the sides differ, or one side has the section twice
 * @throws {GeneratedSignatureMalformedError} if the sections of the text, or of a side, are malformed
 */
const readBodies = (text: string): ReadonlyMap<string, ReadonlySet<string>> => {
    // Conflict markers in a file that verifies were generated, or typed in its sections
    const conflict = checkSignature(text).status === 'valid' ? null : splitConflicts(text);
    if (conflict === null) {
        return new Map(scanSections(text).map(({ id, body }) => [id, new Set([body])]));
    }

    const bodies = new Map<string, Set<string>>();
    try {
        // A section that one side moved can merge cleanly in one place, and conflict in the other
        const sections = [conflict.ours, conflict.theirs].flatMap(side =>
            scanSections(side, { canRepeat: true })
        );
        for (const { id, body } of sections) {
            bodies.set(id, (bodies.get(id) ?? new Set()).add(body));
        }
    } catch (err) {
        throw new GeneratedSignatureMalformedError({
            reason: 'merge-conflict',
            line: conflict.line,
            // Scanning only throws malformed errors. Its line is of the side, so it would only mislead
            detail: `one side has malformed sections (${(err as GeneratedSignatureMalformedError).reason})`,
        });
    }
    return bodies;
};

/**
 * Carry manual edits from an existing file over into freshly generated text.
 *
 * Sections are matched by id, not position, so the generator can add, remove or reorder them.
 *
 * The existing file may have merge conflicts, as Git leaves them. Those outside of sections don't matter, since that
 * text is generated again. A section is kept if both sides have the same body, or only one side has the section. Markers
 * in a file that verifies aren't conflicts, but part of it.
 *
 * @param params - texts to merge
 * @param params.generated - new generator output, with default section bodies
 * @param params.existing - current file content
 * @returns merged text, and the ids of sections whose edits it doesn't have
 * @throws {GeneratedSignatureMalformedError} if either text's sections are malformed
 */
export const mergeSections = ({
    generated,
    existing,
}: {
    generated: string;
    existing: string;
}): MergeResult => {
    const existingBodies = readBodies(existing);
    const generatedSections = scanSections(generated);
    const generatedIds = new Set(generatedSections.map(({ id }) => id));

    return {
        text: replaceBodies(generated, generatedSections, section => {
            const [body = section.body, other] = existingBodies.get(section.id) ?? [];
            return other === undefined ? body : section.body;
        }),
        orphans: existingBodies
            .entries()
            .filter(
                ([id, bodies]) =>
                    !generatedIds.has(id) && bodies.values().some(body => body.trim() !== '')
            )
            .map(([id]) => id)
            .toArray(),
        conflicts: generatedSections
            .filter(({ id }) => (existingBodies.get(id)?.size ?? 0) > 1)
            .map(({ id }) => id),
    };
};

export type ManualSectionOptions = CommentOptions & {
    readonly id: string;
    /**
     * Default content, used until someone edits it.
     */
    readonly body?: string;
    /**
     * Prefixed to the markers and each non-blank body line.
     */
    readonly indent?: string;
};

/**
 * Render a manual section, for a generator to embed in its output.
 *
 * @param options - section id, default body, and comment syntax
 * @returns marker lines around the body, without a trailing line break
 * @throws {GeneratedSignatureSectionIdError} if the id is not valid
 */
export const manualSection = ({
    id,
    body = '',
    indent = '',
    ...options
}: ManualSectionOptions): string => {
    if (!isValidSectionId(id)) {
        throw new GeneratedSignatureSectionIdError(id);
    }
    const style = resolveCommentStyle(options);
    const lines = body === '' ? [] : body.replace(/\n$/v, '').split('\n');
    return [
        renderComment(style, `@manual-start ${id}`),
        ...lines,
        renderComment(style, `@manual-end ${id}`),
    ]
        .map(line => (line.trim() === '' ? line : indent + line))
        .join('\n');
};
