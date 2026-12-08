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
 * Indentation of the file, so inserted text matches the lines around it. Line endings need no option: jsonc-parser's
 * formatter takes the document's own, and `\n` in a document without any (`getEOL`,
 * https://github.com/microsoft/node-jsonc-parser/blob/v3.3.1/src/impl/format.ts).
 *
 * @param text - file content
 * @returns options for `jsonc-parser`'s `modify`
 */
const detectFormatting = (text: string): FormattingOptions => {
    const indent = /^(?<indent>[\t ]+)\S/mv.exec(text)?.groups?.indent ?? '  ';
    // With tabs, each level is one tab whatever the tab size
    return indent.startsWith('\t')
        ? { insertSpaces: false, tabSize: 1 }
        : { insertSpaces: true, tabSize: indent.length };
};

/**
 * Edits a JSONC document one value at a time, keeping its comments and the layout of everything else.
 * jsonc-parser may move or drop a comment next to the value that changes: removing a property takes the comment above
 * it, and appending to an array moves a comment after its last element to after the new one.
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
     * Turns one list of strings into another.
     * When the new list only appends to the old one, the elements are appended, so comments in the list stay
     * (one after the last element moves after the new ones).
     * Otherwise the list is replaced whole, and comments inside it are lost.
     * Elements are never removed one at a time: in jsonc-parser 3.3.1, removing the last element of a list
     * written on one line leaves invalid JSON (`["x", "y"]` becomes `["x""]`).
     *
     * @param path - path to the list
     * @param before - the list as it is
     * @param after - the list it becomes
     */
    public setList(path: JSONPath, before: readonly string[], after: readonly string[]): void {
        if (before.some((value, index) => after[index] !== value)) {
            this.set(path, after);
            return;
        }
        for (const value of after.slice(before.length)) {
            this.set([...path, -1], value);
        }
    }
}
