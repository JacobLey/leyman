import type { FormattingOptions, JSONPath, ParseError } from 'jsonc-parser';
import { applyEdits, modify, parse, printParseErrorCode } from 'jsonc-parser';
import { TurboLifecycleError } from './errors.js';

/**
 * Parses JSON with comments and trailing commas, as Turborepo reads `turbo.json`.
 *
 * @param text - file content
 * @param file - file name, for the error message
 * @returns parsed value
 * @throws {TurboLifecycleError} if the text isn't valid JSONC
 */
export const parseJsonc = (text: string, file: string): unknown => {
    const errors: ParseError[] = [];
    const value: unknown = parse(text, errors, { allowTrailingComma: true });
    const [error] = errors;
    if (error) {
        throw new TurboLifecycleError(
            `Failed to parse ${file}: ${printParseErrorCode(error.error)} at offset ${error.offset}`
        );
    }
    return value;
};

/**
 * Indentation and line endings of the file, so inserted text matches the lines around it.
 *
 * @param text - file content
 * @returns options for `jsonc-parser`'s `modify`
 */
const detectFormatting = (text: string): FormattingOptions => {
    const indent = /^(?<indent>[\t ]+)\S/mv.exec(text)?.groups?.indent ?? '  ';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    // With tabs, each level is one tab whatever the tab size
    return indent.startsWith('\t')
        ? { insertSpaces: false, tabSize: 1, eol }
        : { insertSpaces: true, tabSize: indent.length, eol };
};

/**
 * Edits a JSONC document one value at a time, keeping its comments and the layout of everything else.
 */
export class JsoncEditor {
    #text: string;
    readonly #formattingOptions: FormattingOptions;

    /**
     * @param text - file content
     */
    public constructor(text: string) {
        this.#text = text;
        this.#formattingOptions = detectFormatting(text);
    }

    /**
     * The document with every edit so far.
     *
     * @returns file content
     */
    public get text(): string {
        return this.#text;
    }

    /**
     * Sets a value, adding the property (at the end of its object) when it doesn't exist.
     * `undefined` removes the property or array element.
     * `-1` as the last array index appends to the array.
     *
     * @param path - keys and array indexes to the value
     * @param value - new value
     */
    public set(path: JSONPath, value: unknown): void {
        this.#text = applyEdits(
            this.#text,
            modify(this.#text, path, value, { formattingOptions: this.#formattingOptions })
        );
    }

    /**
     * Turns one list of strings into another that keeps a subsequence of it in order and appends the rest,
     * removing and appending elements rather than rewriting the list, so comments between kept elements stay.
     *
     * @param path - path to the list
     * @param before - the list as it is
     * @param after - the list it becomes
     */
    public setList(path: JSONPath, before: readonly string[], after: readonly string[]): void {
        let kept = 0;
        const removed: number[] = [];
        for (const [index, value] of before.entries()) {
            if (after[kept] === value) {
                kept++;
            } else {
                removed.push(index);
            }
        }
        for (const index of removed.toReversed()) {
            this.set([...path, index], undefined);
        }
        for (const value of after.slice(kept)) {
            this.set([...path, -1], value);
        }
    }
}
