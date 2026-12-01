/**
 * The `idn-hostname` and `idn-email` formats, for Ajv's `formats` option:
 * `makeValidator(schema, { formats: idnFormats })`.
 *
 * A separate entry point (`juniper-validator/idn`), as they need about 14 kB (gzipped) of Unicode tables and
 * punycode-esm, which validators without them shouldn't load.
 */
import { isIdnEmail } from './idn-email.js';
import { isIdnHostname } from './idn-hostname.js';

/**
 * Validators of the `idn-hostname` and `idn-email` formats, by format name.
 */
export const idnFormats: Readonly<
    Record<'idn-email' | 'idn-hostname', (value: string) => boolean>
> = {
    'idn-email': isIdnEmail,
    'idn-hostname': isIdnHostname,
};
