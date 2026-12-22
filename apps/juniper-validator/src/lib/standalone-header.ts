/**
 * Cuts the header Ajv's standalone code for one function starts with, which exports it: a generated module returns the
 * function from the scope it wraps the code in instead. `"use strict"` changes nothing in a module, which is strict.
 *
 * @param source - Ajv's standalone code
 * @param name - the name of the validate function it exports
 * @param newline - what Ajv writes after a statement: a newline with `code.lines`, nothing otherwise
 * @returns the code after the header
 * @throws {Error} for code that doesn't start with the header, as a later version of Ajv may write
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/standalone/index.ts#L29-L38
 */
export const removeHeader = (source: string, name: string, newline: string): string => {
    const header = `"use strict";${newline}module.exports = ${name};${newline}module.exports.default = ${name};${newline}`;
    if (!source.startsWith(header)) {
        throw new Error(
            `standaloneModule doesn't recognise the code this version of Ajv generates: it doesn't start with ${JSON.stringify(header)}`
        );
    }
    return source.slice(header.length);
};
