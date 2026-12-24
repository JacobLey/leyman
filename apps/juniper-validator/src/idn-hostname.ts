/**
 * The `idn-hostname` format, which ajv-formats lacks: JSON Schema 2020-12 defines it by RFC 5890 section 2.3.2.3, an
 * internationalized domain name of A-labels, U-labels and NR-LDH labels.
 *
 * A name is first processed as UTS #46 does, as browsers and the JSON Schema Test Suite do: its code points are mapped
 * (`Ａ` to `a`, `。` to `.`, a soft hyphen removed) and the result normalized to NFC, which IDNA2008 allows before a
 * lookup (RFC 5891 section 5.2). Each label must then be valid by IDNA2008 itself, which is stricter than UTS #46
 * (symbols such as `☃` are DISALLOWED).
 *
 * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation#section-7.3.3}
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5891#section-5}
 *
 * @see {@link https://www.unicode.org/reports/tr46/#Processing}
 */
import { decode, encode } from 'punycode-esm';
import {
    bidiClass,
    combiningMark,
    derivedProperty,
    joiningType,
    mapCodePoints,
    script,
} from './unicode.js';

const acePrefix = 'xn--';
// RFC 1034 section 3.1, counted in A-labels: 63 octets per label, and 255 for a name in DNS's wire format, which is 253
// written out without a trailing dot
const maxLabelLength = 63;
const maxNameLength = 253;

const zeroWidthNonJoiner = '\u{200C}';
const zeroWidthJoiner = '\u{200D}';
const middleDot = '\u{B7}';
const greekKeraia = '\u{375}';
const hebrewGeresh = '\u{5F3}';
const hebrewGershayim = '\u{5F4}';
const katakanaMiddleDot = '\u{30FB}';

const isAscii = (text: string): boolean => /^\p{ASCII}*$/v.test(text);

/**
 * RFC 5892 appendix A's rule for a CONTEXTJ or CONTEXTO character, or true for any other.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5892#appendix-A}
 *
 * @param label - characters of the label
 * @param index - position in `label` of the character to check
 * @returns whether its context allows it
 */
const isAllowedInContext = (label: readonly string[], index: number): boolean => {
    const before = label[index - 1];
    const after = label[index + 1];
    const char = label[index]!;
    const isAfterVirama = before !== undefined && combiningMark(before) === 'Virama';
    switch (char) {
        // A.1 ZERO WIDTH NON-JOINER: after a virama, or between joining letters:
        // (Joining_Type:{L,D})(Joining_Type:T)*\u200C(Joining_Type:T)*(Joining_Type:{R,D})
        case zeroWidthNonJoiner: {
            const left = label.slice(0, index).findLast(other => joiningType(other) !== 'T');
            const right = label.slice(index + 1).find(other => joiningType(other) !== 'T');
            return (
                isAfterVirama ||
                (left !== undefined &&
                    ['L', 'D'].includes(joiningType(left)) &&
                    right !== undefined &&
                    ['R', 'D'].includes(joiningType(right)))
            );
        }
        // A.2 ZERO WIDTH JOINER: after a virama
        case zeroWidthJoiner: {
            return isAfterVirama;
        }
        // A.3 MIDDLE DOT: between two `l`s
        case middleDot: {
            return before === 'l' && after === 'l';
        }
        // A.4 GREEK LOWER NUMERAL SIGN (KERAIA): before a Greek letter
        case greekKeraia: {
            return after !== undefined && script(after) === 'Greek';
        }
        // A.5 HEBREW PUNCTUATION GERESH and A.6 GERSHAYIM: after a Hebrew letter
        case hebrewGeresh:
        case hebrewGershayim: {
            return before !== undefined && script(before) === 'Hebrew';
        }
        // A.7 KATAKANA MIDDLE DOT: in a label with a Hiragana, Katakana or Han character
        case katakanaMiddleDot: {
            return label.some(other => script(other) === 'Japanese');
        }
        default: {
            // A.8 ARABIC-INDIC DIGITS and A.9 EXTENDED ARABIC-INDIC DIGITS: never in a label with the other set
            if (/[\u{660}-\u{669}]/v.test(char)) {
                return label.every(other => !/[\u{6F0}-\u{6F9}]/v.test(other));
            }
            if (/[\u{6F0}-\u{6F9}]/v.test(char)) {
                return label.every(other => !/[\u{660}-\u{669}]/v.test(other));
            }
            return true;
        }
    }
};

/**
 * Whether a label meets IDNA2008's rules for a U-label (RFC 5891 section 4.2.3) but the Bidi rule, which needs the
 * whole name. An NR-LDH label meets them too, as do the U-labels A-labels decode to.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5891#section-4.2.3}
 *
 * @param label - characters of the label, at least one
 * @returns whether the label is valid
 */
const isValidLabel = (label: readonly string[]): boolean =>
    label.every(char => ['PVALID', 'CONTEXTJ', 'CONTEXTO'].includes(derivedProperty(char))) &&
    // Hyphens (4.2.3.1). With `--` in the third and fourth positions, an ASCII label is an R-LDH label, which isn't
    // valid unless it's an A-label (RFC 5890 section 2.3.1), and an A-label is checked once decoded.
    label[0] !== '-' &&
    label.at(-1) !== '-' &&
    !(label[2] === '-' && label[3] === '-') &&
    // Leading combining marks (4.2.3.2)
    combiningMark(label[0]!) === 'None' &&
    // Contextual rules (4.2.3.3)
    label.every((_, index) => isAllowedInContext(label, index));

/**
 * Convert a label to the U-label (or NR-LDH label) it stands for, and check it.
 *
 * @param label - label after UTS #46's mapping and normalization
 * @returns characters of the label and the length of its A-label form, or `null` when it's invalid
 */
const convertLabel = (label: string): { chars: string[]; asciiLength: number } | null => {
    let uLabel = label;
    let asciiLength = label.length;
    if (label.startsWith(acePrefix)) {
        // Before decoding it, which takes time by the square of its length
        if (label.length > maxLabelLength) {
            return null;
        }
        // An A-label is the Punycode of a U-label: one with a non-ASCII character, in NFC, that encodes back to the
        // same text (RFC 5890 section 2.3.2.1, RFC 5891 section 5.3). Comparing the encoding also rules out Punycode
        // that decodes to the same characters but isn't what the encoder writes.
        const punycode = label.slice(acePrefix.length);
        try {
            uLabel = decode(punycode);
        } catch {
            return null;
        }
        if (isAscii(uLabel) || uLabel.normalize('NFC') !== uLabel || encode(uLabel) !== punycode) {
            return null;
        }
    } else if (!isAscii(label)) {
        // Punycode writes at least one character per code point, after the prefix, so a label with more code points
        // can't fit (and isn't encoded, as one long enough would overflow Punycode's integers)
        // eslint-disable-next-line @typescript-eslint/no-misused-spread -- Counts code points, as spreading does
        if ([...label].length > maxLabelLength - acePrefix.length) {
            return null;
        }
        asciiLength = acePrefix.length + encode(label).length;
    }
    // eslint-disable-next-line @typescript-eslint/no-misused-spread -- IDNA2008 checks each code point, as spreading yields
    const chars = [...uLabel];
    return asciiLength > 0 && asciiLength <= maxLabelLength && isValidLabel(chars)
        ? { chars, asciiLength }
        : null;
};

/**
 * RFC 5893's Bidi rule, for one label of a name with a right-to-left label.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5893#section-2}
 *
 * @param label - characters of the label
 * @returns whether the label meets the rule
 */
const isValidBidiLabel = (label: readonly string[]): boolean => {
    const classes = label.map(char => bidiClass(char));
    // Conditions 3 and 6 skip trailing nonspacing marks
    const last = classes.findLast(bidi => bidi !== 'NSM');
    // Condition 1: the first is L, R or AL
    if (classes[0] === 'R' || classes[0] === 'AL') {
        return (
            // Condition 2
            classes.every(bidi =>
                ['R', 'AL', 'AN', 'EN', 'ES', 'CS', 'ET', 'ON', 'BN', 'NSM'].includes(bidi)
            ) &&
            // Condition 3
            ['R', 'AL', 'EN', 'AN'].includes(last!) &&
            // Condition 4
            !(classes.includes('EN') && classes.includes('AN'))
        );
    }
    return (
        classes[0] === 'L' &&
        // Condition 5
        classes.every(bidi => ['L', 'EN', 'ES', 'CS', 'ET', 'ON', 'BN', 'NSM'].includes(bidi)) &&
        // Condition 6
        (last === 'L' || last === 'EN')
    );
};

/**
 * The labels of an internationalized domain name, as U-labels (or NR-LDH labels).
 *
 * @param value - domain name
 * @returns characters of each label, or `null` when the name isn't valid
 */
export const parseIdnHostname = (value: string): string[][] | null => {
    // UTS #46 processing steps 1 to 3: map, normalize and break into labels. `String.prototype.normalize` follows the
    // runtime's Unicode version, where the tables here are pinned, so a character newer than either may normalize
    // differently from one runtime to the next.
    const labels = mapCodePoints(value).normalize('NFC').split('.');
    const uLabels: string[][] = [];
    let nameLength = labels.length - 1;
    for (const label of labels) {
        const converted = convertLabel(label);
        if (!converted) {
            return null;
        }
        uLabels.push(converted.chars);
        nameLength += converted.asciiLength;
    }
    // In a name with a right-to-left label (one with an R, AL or AN character), every label meets the Bidi rule
    // (RFC 5893 sections 1.4 and 2)
    const isBidiName = uLabels.some(label =>
        label.some(char => ['R', 'AL', 'AN'].includes(bidiClass(char)))
    );
    return nameLength <= maxNameLength &&
        (!isBidiName || uLabels.every(label => isValidBidiLabel(label)))
        ? uLabels
        : null;
};

/**
 * Whether a string is an internationalized domain name.
 *
 * @param value - string to check
 * @returns whether it's valid
 */
export const isIdnHostname = (value: string): boolean => parseIdnHostname(value) !== null;
