// Reads a skill's frontmatter the one way every script here does. Has no dependencies, so the scripts CI runs straight
// from the checkout, before installing, can use it.

/**
 * A skill's `name` and `description`, from the frontmatter of its `SKILL.md`, as the skills table of `AGENTS.md` reads
 * them (`docs/scripts/populate-docs.mjs` writes the table with this, and `check-skill-references.mjs` and
 * `fork-manifest.mjs` read skills with it). The frontmatter starts the file between `---` lines ending in a line feed,
 * and both are plain values on one line: not quoted, not a block, and without what YAML reads otherwise in a plain value, a `:` before a space or the end (a mapping, which it
 * rejects) or ` #` (a comment). Anything else fails, rather than being misread.
 *
 * @param file - the `SKILL.md`, for the error
 * @param text - its content
 * @returns its name and description
 * @throws {Error} when either is missing or not a plain one-line value
 */
export const readSkillFrontmatter = (file, text) => {
    const frontmatter = /^---\n(?<yaml>.*?)\n---\n/sv.exec(text)?.groups?.yaml ?? '';
    const field = key => {
        const pattern = new RegExp(String.raw`^${key}:(?<value>.*)$(?<continued>\n[\t ])?`, 'mv');
        const match = pattern.exec(frontmatter);
        const value = match?.groups.value.trim();
        if (!value || /^["'>\|]/v.test(value) || match.groups.continued !== undefined) {
            throw new Error(`${file}: frontmatter needs a plain one-line ${key}`);
        }
        if (/:(?:\s|$)| #/v.test(value)) {
            throw new Error(
                `${file}: frontmatter ${key} holds \`: \`, a trailing \`:\` or \` #\`, which YAML doesn't read as text`
            );
        }
        return value;
    };
    return { name: field('name'), description: field('description') };
};
