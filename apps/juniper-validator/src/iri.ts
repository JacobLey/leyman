/**
 * The `iri` and `iri-reference` formats, which ajv-formats lacks: JSON Schema 2020-12 defines them by RFC 3987.
 * Each pattern is the RFC's ABNF, rule for rule, so a rule's name here is its name there.
 *
 * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation#section-7.3.5}
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc3987#section-2.2}
 */

const hexDig = String.raw`[\dA-Fa-f]`;
const pctEncoded = `%${hexDig}${hexDig}`;
// Inside a character class, so `-`, `(` and `)` are escaped. `\w` is ALPHA, DIGIT and `_`
const unreserved = String.raw`\w\-.~`;
const subDelims = String.raw`!$&'\(\)*+,;=`;
const ucschar = [
    String.raw`\u{A0}-\u{D7FF}\u{F900}-\u{FDCF}\u{FDF0}-\u{FFEF}`,
    String.raw`\u{10000}-\u{1FFFD}\u{20000}-\u{2FFFD}\u{30000}-\u{3FFFD}`,
    String.raw`\u{40000}-\u{4FFFD}\u{50000}-\u{5FFFD}\u{60000}-\u{6FFFD}`,
    String.raw`\u{70000}-\u{7FFFD}\u{80000}-\u{8FFFD}\u{90000}-\u{9FFFD}`,
    String.raw`\u{A0000}-\u{AFFFD}\u{B0000}-\u{BFFFD}\u{C0000}-\u{CFFFD}`,
    String.raw`\u{D0000}-\u{DFFFD}\u{E1000}-\u{EFFFD}`,
].join('');
const iprivate = String.raw`\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}`;
const iunreserved = `${unreserved}${ucschar}`;

const scheme = String.raw`[A-Za-z][A-Za-z\d+\-.]*`;

const iuserinfo = `(?:[${iunreserved}${subDelims}:]|${pctEncoded})*`;
const decOctet = String.raw`(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)`;
const ipv4address = String.raw`${decOctet}(?:\.${decOctet}){3}`;
const h16 = `${hexDig}{1,4}`;
const ls32 = `(?:${h16}:${h16}|${ipv4address})`;
const ipv6address = `(?:${[
    `(?:${h16}:){6}${ls32}`,
    `::(?:${h16}:){5}${ls32}`,
    `(?:${h16})?::(?:${h16}:){4}${ls32}`,
    `(?:(?:${h16}:){0,1}${h16})?::(?:${h16}:){3}${ls32}`,
    `(?:(?:${h16}:){0,2}${h16})?::(?:${h16}:){2}${ls32}`,
    `(?:(?:${h16}:){0,3}${h16})?::${h16}:${ls32}`,
    `(?:(?:${h16}:){0,4}${h16})?::${ls32}`,
    `(?:(?:${h16}:){0,5}${h16})?::${h16}`,
    `(?:(?:${h16}:){0,6}${h16})?::`,
].join('|')})`;
const ipvFuture = String.raw`[vV]${hexDig}+\.[${unreserved}${subDelims}:]+`;
const ipLiteral = String.raw`\[(?:${ipv6address}|${ipvFuture})\]`;
const iregName = `(?:[${iunreserved}${subDelims}]|${pctEncoded})*`;
const ihost = `(?:${ipLiteral}|${ipv4address}|${iregName})`;
const iauthority = String.raw`(?:${iuserinfo}@)?${ihost}(?::\d*)?`;

const ipchar = `(?:[${iunreserved}${subDelims}:@]|${pctEncoded})`;
const isegment = `${ipchar}*`;
const isegmentNz = `${ipchar}+`;
// A relative reference's first segment has no `:`, which would read as a scheme
const isegmentNzNc = `(?:[${iunreserved}${subDelims}@]|${pctEncoded})+`;
const ipathAbempty = `(?:/${isegment})*`;
const ipathAbsolute = `/(?:${isegmentNz}(?:/${isegment})*)?`;
const ipathRootless = `${isegmentNz}(?:/${isegment})*`;
const ipathNoscheme = `${isegmentNzNc}(?:/${isegment})*`;

const iquery = String.raw`(?:${ipchar}|[${iprivate}\/?])*`;
const ifragment = String.raw`(?:${ipchar}|[\/?])*`;
const queryAndFragment = String.raw`(?:\?${iquery})?(?:#${ifragment})?`;

// The empty alternative is `ipath-empty`
const ihierPart = `(?://${iauthority}${ipathAbempty}|${ipathAbsolute}|${ipathRootless}|)`;
const irelativePart = `(?://${iauthority}${ipathAbempty}|${ipathAbsolute}|${ipathNoscheme}|)`;

const iri = `${scheme}:${ihierPart}${queryAndFragment}`;
const irelativeRef = `${irelativePart}${queryAndFragment}`;

/**
 * An absolute IRI, with a scheme: RFC 3987's `IRI` rule.
 */
// eslint-disable-next-line regexp/no-empty-alternative, regexp/no-trivially-nested-quantifier, regexp/no-useless-non-capturing-group, regexp/prefer-question-quantifier, regexp/sort-character-class-elements -- Built from the RFC's rules as written, which merging or reordering would obscure
export const iriPattern = new RegExp(`^${iri}$`, 'v');

/**
 * An IRI, or a reference relative to one: RFC 3987's `IRI-reference` rule.
 */
// eslint-disable-next-line regexp/no-empty-alternative, regexp/no-trivially-nested-quantifier, regexp/no-useless-non-capturing-group, regexp/prefer-question-quantifier, regexp/sort-character-class-elements -- Built from the RFC's rules as written, which merging or reordering would obscure
export const iriReferencePattern = new RegExp(`^(?:${iri}|${irelativeRef})$`, 'v');
