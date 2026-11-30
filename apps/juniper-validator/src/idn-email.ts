/**
 * The `idn-email` format, which ajv-formats lacks: JSON Schema 2020-12 defines it by RFC 6531, an email address whose
 * local part may hold any Unicode (RFC 6532) and whose domain may be internationalized.
 *
 * The local part is RFC 5321's Dot-string or Quoted-string, each with `UTF8-non-ascii` added (RFC 6531 section 3.3).
 * A Dot-string's ASCII characters are the ones ajv-formats' `email` allows, and neither limits its length. The domain is
 * an `idn-hostname` with at least two labels, as `email` requires of its domain, or an IPv4 or IPv6 address literal.
 *
 * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation#section-7.3.2}
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc6531#section-3.3}
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5321#section-4.1.2}
 */
import { parseIdnHostname } from './idn-hostname.js';

// RFC 6532 section 3.1: any Unicode scalar value outside ASCII, which UTF-8 can encode (so not a lone surrogate)
const utf8NonAscii = String.raw`\u{80}-\u{D7FF}\u{E000}-\u{10FFFF}`;

// Inside a character class, so `-`, `/`, `{`, `|` and `}` are escaped, and `` ` `` (U+60) is written as an escape to
// fit in a template literal. `\w` is ALPHA, DIGIT and `_`
const atext = String.raw`[\w!#$%&'*+\-\/=?^\u{60}\{\|\}~${utf8NonAscii}]`;
const dotString = String.raw`${atext}+(?:\.${atext}+)*`;
// Printable ASCII but `"` and `\`, or `\` before any printable ASCII
const qtextSmtp = String.raw`[\u{20}\u{21}\u{23}-\u{5B}\u{5D}-\u{7E}${utf8NonAscii}]`;
const quotedPairSmtp = String.raw`\\[\u{20}-\u{7E}]`;
const quotedString = `"(?:${qtextSmtp}|${quotedPairSmtp})*"`;

/**
 * A local part and the `@` after it. Neither form holds an `@` outside quotes, so the rest is the domain.
 */
const localPartPattern = new RegExp(`^(?:${dotString}|${quotedString})@`, 'v');

// RFC 5321 section 4.1.3. Unlike a URI's, an IPv4 address literal's numbers may have leading zeros
const snum = String.raw`(?:25[0-5]|2[0-4]\d|[01]?\d?\d)`;
const ipv4AddressLiteral = String.raw`${snum}(?:\.${snum}){3}`;
const ipv6Hex = String.raw`[\dA-Fa-f]{1,4}`;
const ipv6FullGroups = 8;
const ipv6v4FullGroups = 6;
// The `::` stands for at least two groups of zeros, so at most 6 groups surround it, or 4 before an IPv4 address
const ipv6CompressedGroups = 6;
const ipv6v4CompressedGroups = 4;

/**
 * Groups of an IPv6 address, joined with `:`.
 *
 * @param count - number of groups
 * @returns pattern of `count` groups
 */
const ipv6Groups = (count: number): string =>
    count === 0 ? '' : `${ipv6Hex}(?::${ipv6Hex}){${count - 1}}`;

/**
 * The forms of an IPv6 address with `::`, by how many groups precede it.
 *
 * @param max - most groups before and after the `::`, together
 * @param suffix - what follows the groups after the `::`, when there are any
 * @returns pattern of each form
 */
const ipv6Compressed = (max: number, suffix: string): string[] =>
    Array.from({ length: max + 1 }, (_, before) => {
        const after = max - before;
        const groupsAfter =
            after === 0 ? '' : `(?:${ipv6Hex}(?::${ipv6Hex}){0,${after - 1}}${suffix})?`;
        return `${ipv6Groups(before)}::${groupsAfter}`;
    });

const ipv6Addr = [
    // IPv6-full
    ipv6Groups(ipv6FullGroups),
    // IPv6-comp
    ...ipv6Compressed(ipv6CompressedGroups, ''),
    // IPv6v4-full
    `${ipv6Groups(ipv6v4FullGroups)}:${ipv4AddressLiteral}`,
    // IPv6v4-comp
    ...ipv6Compressed(ipv6v4CompressedGroups, ':').map(form => `${form}${ipv4AddressLiteral}`),
].join('|');

/**
 * An address literal. Its general form takes a tag IANA registers, and IPv6 is the only one, so only the IPv4 and IPv6
 * forms are valid. ABNF strings ignore case, so `IPv6:` does too.
 */
const addressLiteralPattern = new RegExp(
    String.raw`^\[(?:${ipv4AddressLiteral}|[Ii][Pp][Vv]6:(?:${ipv6Addr}))\]$`,
    'v'
);

/**
 * Whether a string is an internationalized email address.
 *
 * @param value - string to check
 * @returns whether it's valid
 */
export const isIdnEmail = (value: string): boolean => {
    const localPart = localPartPattern.exec(value);
    if (!localPart) {
        return false;
    }
    const domain = value.slice(localPart[0].length);
    if (domain.startsWith('[')) {
        return addressLiteralPattern.test(domain);
    }
    const labels = parseIdnHostname(domain);
    return labels !== null && labels.length >= 2;
};
