/**
 * The `idn-hostname` and `idn-email` formats, for Ajv's `formats` option:
 * `makeValidator(schema, { formats: idnFormats })`.
 *
 * A separate entry point (`juniper-validator/idn`), as they need about 14 kB (gzipped) of Unicode tables and
 * punycode-esm, which validators without them shouldn't load.
 */
import type { IdnFormat } from './lib/idn-format.js';
import { isIdnEmail } from './idn-email.js';
import { isIdnHostname } from './idn-hostname.js';
import { idnFormatName } from './lib/idn-format.js';

/**
 * Mark a format function with its format's name, for `standaloneModule`.
 *
 * @param name - format name
 * @param isValid - format function
 * @returns the same function
 */
const mark = (
    name: IdnFormat[typeof idnFormatName],
    isValid: (value: string) => boolean
): IdnFormat => Object.defineProperty(isValid, idnFormatName, { value: name }) as IdnFormat;

/**
 * Validators of the `idn-hostname` and `idn-email` formats, by format name.
 */
export const idnFormats: Readonly<
    Record<'idn-email' | 'idn-hostname', (value: string) => boolean>
> = {
    'idn-email': mark('idn-email', isIdnEmail),
    'idn-hostname': mark('idn-hostname', isIdnHostname),
};
