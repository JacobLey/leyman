/* c8 ignore start */ // eslint-disable-line capitalized-comments -- c8 reads its directive lowercase. Run by hand, as it downloads from unicode.org, so no test runs it
// Writes `src/idna-tables.ts`, the Unicode data the `idn-hostname` and `idn-email` formats need, from one pinned version
// of the Unicode Character Database and of UTS #46's mapping table.
//
//   nx run juniper-validator:generate-idna-tables [-- <directory>]
//
// Each source file is downloaded from unicode.org, or read from `<directory>` (laid out as
// `https://www.unicode.org/Public/<version>/` is), and checked against its SHA-256 hash below, so a regeneration is
// reproducible and a changed download fails. The output is signed with generated-signature, so ESLint fails on a hand
// edit. Nothing in `verify` runs this: the output is committed, and only changes with the pinned version. To move to a
// new Unicode version once it's final and at least 7 days old, change `unicodeVersion` and run this: it fails naming
// each file's new hash, to copy into `sources`.

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sign, signatureToken } from 'generated-signature';

const unicodeVersion = '18.0.0';

// Each file this reads, by its path under `https://www.unicode.org/Public/<version>/`, and its SHA-256 hash
const sources = {
    'idna/Idna2008.txt': 'd99cba9b2c4cb418f68cfa2e43447cdbff1bfd8b64209ab8eec83f3b131d284d',
    'idna/IdnaMappingTable.txt': 'a03b1eb38032268c696406a83f0972d6a815acd2c8d4151d42ec0fda70ffced1',
    'ucd/Blocks.txt': 'a58f8d322f3c5e254f9f97b1cbf76a454a7e02de6ac35619a5e4f27aaabfd553',
    'ucd/DerivedCoreProperties.txt':
        '09c928886a178fcafd93c29e4bd59073a058e5a100b716d425cb563ab50f68c9',
    'ucd/DerivedNormalizationProps.txt':
        '98ac7f67d985fe781e317f6182e885e94cabb0c314769e6dd73e48b226931ccd',
    'ucd/HangulSyllableType.txt':
        '0468ce5e735a6e3f0e9d12ec006410e86cedc515c34706704c756808a6cf740e',
    'ucd/PropList.txt': 'f438f532e8737bb8a2702126cdf9c4af5e357c58c7acf9d9eb2fc7c1a1d955d6',
    'ucd/Scripts.txt': '0071fd81b6aeae25f6e8bce8efec3066a6476a91b49bdb2f52dc76e817862a6a',
    'ucd/extracted/DerivedBidiClass.txt':
        'd9e23222522551348ea1ccfbb4f62efbf98982afb95840f8959c08ed992c5607',
    'ucd/extracted/DerivedCombiningClass.txt':
        'ef6b2611cfb660dba3f6b458b9eb4b05f44ed2417302ee7749d7f0f348793121',
    'ucd/extracted/DerivedGeneralCategory.txt':
        'd6b151d2d40ee9b1876d26f417980f45ffae47b6055ccf7203cb31f07a030f94',
    'ucd/extracted/DerivedJoiningType.txt':
        'e2408ff2c92b175b0f7bf62c989bbb54c7b077528fe31f8d69b96fa09e7d61ed',
};

const codePointCount = 0x110000;
const hexRadix = 16;
const outputPath = new URL('../src/idna-tables.ts', import.meta.url);

// Each file's text, by its path, read from `directory` or downloaded when it's `undefined`. Fails naming the hash of
// each file that doesn't match.
const readSources = async directory => {
    const entries = await Promise.all(
        Object.entries(sources).map(async ([file, expected]) => {
            let bytes;
            if (directory) {
                bytes = await readFile(path.join(directory, file));
            } else {
                const url = `https://www.unicode.org/Public/${unicodeVersion}/${file}`;
                const response = await fetch(url);
                if (!response.ok) {
                    throw new Error(`${url}: ${response.status} ${response.statusText}`);
                }
                bytes = Buffer.from(await response.arrayBuffer());
            }
            const actual = createHash('sha256').update(bytes).digest('hex');
            return { file, expected, actual, text: bytes.toString('utf8') };
        })
    );
    const mismatched = entries.filter(({ expected, actual }) => expected !== actual);
    if (mismatched.length > 0) {
        throw new Error(
            [
                `SHA-256 mismatch for Unicode ${unicodeVersion}:`,
                ...mismatched.map(({ file, actual }) => `    '${file}': '${actual}',`),
            ].join('\n')
        );
    }
    return Object.fromEntries(entries.map(({ file, text }) => [file, text]));
};

// Each data line of a UCD file, without its comment: the code points of its first field, and its other fields
const dataLines = text =>
    text
        .split('\n')
        .map(line => line.replace(/#.*/v, '').trim())
        .filter(Boolean)
        .map(line => {
            const [range, ...fields] = line.split(';').map(field => field.trim());
            const [first, last = first] = range.split('..', 2);
            return {
                first: Number.parseInt(first, hexRadix),
                last: Number.parseInt(last, hexRadix),
                fields,
            };
        });

// A property's value for every code point, from `range ; value` lines. `missing` is the value of code points the file
// doesn't list, from its `@missing` line.
const readProperty = (text, missing) => {
    const values = Array.from({ length: codePointCount }, () => missing);
    for (const { first, last, fields } of dataLines(text)) {
        values.fill(fields[0], first, last + 1);
    }
    return values;
};

// The code points with a binary property, from `range ; property` lines
const readBinaryProperty = (text, property) => {
    const codePoints = new Set();
    for (const { first, last, fields } of dataLines(text)) {
        if (fields[0] !== property) {
            continue;
        }
        for (let cp = first; cp <= last; cp++) {
            codePoints.add(cp);
        }
    }
    return codePoints;
};

// RFC 5892's Exceptions (F), section 2.6, which are part of the RFC rather than the Unicode data:
// https://www.rfc-editor.org/rfc/rfc5892#section-2.6
const exceptions = readProperty(
    `
    00DF; PVALID
    03C2; PVALID
    06FD; PVALID
    06FE; PVALID
    0F0B; PVALID
    3007; PVALID
    00B7; CONTEXTO
    0375; CONTEXTO
    05F3; CONTEXTO
    05F4; CONTEXTO
    30FB; CONTEXTO
    0660..0669; CONTEXTO
    06F0..06F9; CONTEXTO
    0640; DISALLOWED
    07FA; DISALLOWED
    302E; DISALLOWED
    302F; DISALLOWED
    3031..3035; DISALLOWED
    303B; DISALLOWED
    `,
    null
);

// RFC 5892's IgnorableBlocks (D), section 2.4
const ignorableBlocks = new Set([
    'Combining Diacritical Marks for Symbols',
    'Musical Symbols',
    'Ancient Greek Musical Notation',
]);

// RFC 5892's LetterDigits (A), section 2.1
const letterDigits = new Set(['Ll', 'Lu', 'Lo', 'Nd', 'Lm', 'Mn', 'Mc']);

// RFC 5892's LDH (E), section 2.5
const isLdh = cp => /^[\-0-9a-z]$/v.test(String.fromCodePoint(cp));

// RFC 5892's OldHangulJamo (I), section 2.9
const oldHangulJamo = new Set(['L', 'V', 'T']);

// Each code point's derived property, by RFC 5892 section 3: https://www.rfc-editor.org/rfc/rfc5892#section-3
// BackwardCompatible (G) is empty, as no update to RFC 5892 has added to it.
const deriveProperty = files => {
    const generalCategory = readProperty(files['ucd/extracted/DerivedGeneralCategory.txt'], 'Cn');
    const noncharacters = readBinaryProperty(files['ucd/PropList.txt'], 'Noncharacter_Code_Point');
    const whitespace = readBinaryProperty(files['ucd/PropList.txt'], 'White_Space');
    const joinControls = readBinaryProperty(files['ucd/PropList.txt'], 'Join_Control');
    const defaultIgnorables = readBinaryProperty(
        files['ucd/DerivedCoreProperties.txt'],
        'Default_Ignorable_Code_Point'
    );
    // Unstable (B) is `toNFKC(toCaseFold(toNFKC(cp))) != cp`. `Changes_When_NFKC_Casefolded` is the same comparison,
    // except that NFKC_Casefold also removes default ignorable code points, which IgnorableProperties (C) disallows
    const unstable = readBinaryProperty(
        files['ucd/DerivedNormalizationProps.txt'],
        'Changes_When_NFKC_Casefolded'
    );
    const block = readProperty(files['ucd/Blocks.txt'], 'No_Block');
    const hangulSyllableType = readProperty(files['ucd/HangulSyllableType.txt'], 'NA');

    return Array.from({ length: codePointCount }, (_, cp) => {
        if (exceptions[cp] !== null) {
            return exceptions[cp];
        }
        if (generalCategory[cp] === 'Cn' && !noncharacters.has(cp)) {
            return 'UNASSIGNED';
        }
        if (isLdh(cp)) {
            return 'PVALID';
        }
        if (joinControls.has(cp)) {
            return 'CONTEXTJ';
        }
        if (
            unstable.has(cp) ||
            defaultIgnorables.has(cp) ||
            whitespace.has(cp) ||
            noncharacters.has(cp) ||
            ignorableBlocks.has(block[cp]) ||
            oldHangulJamo.has(hangulSyllableType[cp])
        ) {
            return 'DISALLOWED';
        }
        return letterDigits.has(generalCategory[cp]) ? 'PVALID' : 'DISALLOWED';
    });
};

const formatCodePoint = cp => `U+${cp.toString(hexRadix).toUpperCase()}`;

// Fails unless the derived property matches the one Unicode publishes in `Idna2008.txt`, computed by the same RFC
const checkDerivedProperty = (derived, published) => {
    const expected = readProperty(published, 'UNASSIGNED');
    const differences = derived
        .map((value, cp) =>
            value === expected[cp]
                ? null
                : `${formatCodePoint(cp)}: ${value}, where Unicode has ${expected[cp]}`
        )
        .filter(Boolean);
    if (differences.length > 0) {
        throw new Error(
            `The derived property differs from Idna2008.txt:\n${differences.join('\n')}`
        );
    }
};

const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const vlqBase = 32;

// Base64 VLQ, as in source maps: five bits per digit, least significant first, with 32 added to every digit but a
// number's last
const encodeVlq = numbers =>
    numbers
        .map(number => {
            let digits = '';
            let rest = number;
            do {
                const digit = rest % vlqBase;
                rest = Math.floor(rest / vlqBase);
                digits += base64[rest > 0 ? digit + vlqBase : digit];
            } while (rest > 0);
            return digits;
        })
        .join('');

// Zigzag encoding, so a signed number is a non-negative one: 0, -1, 1, -2... are 0, 1, 2, 3...
const zigzag = number => (number >= 0 ? number * 2 : -number * 2 - 1);

// A table of ranges: each number is `gap * values.length + value`, where `gap` is the distance from the previous range's
// start (the first range starts at 0) and `value` the index in `values` of every code point up to the next range's
// start. Code points where `isRelevant` is false take the value before them, so they never start a range.
const encodeRanges = (values, valueAt, isRelevant) => {
    const numbers = [];
    let previousStart = 0;
    let current = null;
    for (let cp = 0; cp < codePointCount; cp++) {
        const value = isRelevant(cp) ? valueAt(cp) : current;
        if (value === current) {
            continue;
        }
        const index = values.indexOf(value);
        if (index === -1) {
            throw new Error(`${formatCodePoint(cp)} has ${value}, which isn't one of ${values}`);
        }
        // The first range starts at 0, whichever code point first needs it
        const start = current === null ? 0 : cp;
        numbers.push((start - previousStart) * values.length + index);
        previousStart = start;
        current = value;
    }
    return encodeVlq(numbers);
};

// The kinds of record in the mapping table
const ignored = 0;
const consecutive = 1;
const alternate = 2;
const sequence = 3;
const kindCount = 4;

// UTS #46's mapping of `mapped` and `ignored` code points (https://www.unicode.org/reports/tr46/#IDNA_Mapping_Table).
// The others keep their code point: `valid` and `deviation` ones (Nontransitional Processing), and `disallowed` ones,
// which the IDNA2008 check rejects.
//
// Each record is a gap from the end of the record before, then a header, `kind + 4 * (count - 1)`, of one kind:
// - ignored: `count` consecutive code points removed
// - consecutive: `count` consecutive code points, each mapped to one code point, itself plus a delta
// - alternate: `count` code points two apart, each mapped to itself plus a delta, and the code points between them kept,
//   as with case pairs
// - sequence: one code point mapped to `count` code points
//
// A consecutive or alternate record is followed by its delta less the delta of the consecutive or alternate record
// before, as runs of letters map to the same few targets. A sequence record is followed by its code points, the first
// less the first of the sequence record before and each other less the one before it. These differences are zigzag
// encoded.
const encodeMapping = text => {
    // What each mapped code point maps to, or an empty list for each ignored one
    const targets = new Map();
    for (const { first, last, fields } of dataLines(text)) {
        const [status, target] = fields;
        if (status !== 'mapped' && status !== 'ignored') {
            continue;
        }
        const codePoints =
            status === 'mapped' ? target.split(' ').map(hex => Number.parseInt(hex, hexRadix)) : [];
        for (let cp = first; cp <= last; cp++) {
            targets.set(cp, codePoints);
        }
    }
    const singleDelta = cp => {
        const target = targets.get(cp);
        return target?.length === 1 ? target[0] - cp : null;
    };

    const numbers = [];
    let previousEnd = -1;
    let previousDelta = 0;
    let previousTarget = 0;
    const sourceCodePoints = targets
        .keys()
        .toArray()
        .toSorted((a, b) => a - b);
    for (const start of sourceCodePoints) {
        if (start <= previousEnd) {
            continue;
        }
        const target = targets.get(start);
        let kind = sequence;
        let count = target.length;
        let end = start;
        if (target.length === 0) {
            kind = ignored;
            count = 1;
            while (targets.get(end + 1)?.length === 0) {
                end++;
                count++;
            }
        } else if (target.length === 1) {
            const delta = singleDelta(start);
            kind = consecutive;
            while (singleDelta(end + 1) === delta) {
                end++;
                count++;
            }
            // Or every other code point, as long as the ones between keep theirs
            if (count === 1) {
                while (singleDelta(end + 2) === delta && !targets.has(end + 1)) {
                    kind = alternate;
                    end += 2;
                    count++;
                }
            }
        }
        numbers.push(start - previousEnd - 1, kind + kindCount * (count - 1));
        if (kind === consecutive || kind === alternate) {
            numbers.push(zigzag(target[0] - start - previousDelta));
            previousDelta = target[0] - start;
        } else if (kind === sequence) {
            numbers.push(
                ...target.map((cp, index) => zigzag(cp - (target[index - 1] ?? previousTarget)))
            );
            previousTarget = target[0];
        }
        previousEnd = end;
    }
    return encodeVlq(numbers);
};

const quote = value => `'${value}'`;

// A table of ranges as a TypeScript export. Only `values` is `as const`, for the lookup's return type: the encoded
// strings are typed `string`, so the declaration file doesn't repeat them as literal types.
const rangesExport = ({ name, comment, values, ranges }) =>
    [
        '/**',
        ...comment.map(line => ` * ${line}`),
        ' */',
        `export const ${name} = {`,
        `    values: [${values.map(value => quote(value)).join(', ')}] as const,`,
        `    ranges: '${ranges}',`,
        '};',
    ].join('\n');

const files = await readSources(process.argv[2]);

const derived = deriveProperty(files);
checkDerivedProperty(derived, files['idna/Idna2008.txt']);
const derivedValues = ['PVALID', 'CONTEXTJ', 'CONTEXTO', 'DISALLOWED', 'UNASSIGNED'];
const isAllowed = cp => ['PVALID', 'CONTEXTJ', 'CONTEXTO'].includes(derived[cp]);

const bidiClass = readProperty(files['ucd/extracted/DerivedBidiClass.txt'], 'L');
const bidiValues = [...new Set(bidiClass.filter((_, cp) => isAllowed(cp)))].toSorted((a, b) =>
    a.localeCompare(b)
);

const joiningType = readProperty(files['ucd/extracted/DerivedJoiningType.txt'], 'U');
const joiningValues = ['D', 'L', 'R', 'T', 'U'];
const joiningValue = cp => (joiningValues.includes(joiningType[cp]) ? joiningType[cp] : 'U');

const generalCategory = readProperty(files['ucd/extracted/DerivedGeneralCategory.txt'], 'Cn');
const combiningClass = readProperty(files['ucd/extracted/DerivedCombiningClass.txt'], '0');
const markValue = cp => {
    const isMark = generalCategory[cp].startsWith('M');
    if (combiningClass[cp] === '9') {
        if (!isMark) {
            throw new Error(`${formatCodePoint(cp)} is a virama but not a mark`);
        }
        return 'Virama';
    }
    return isMark ? 'Mark' : 'None';
};

const scripts = readProperty(files['ucd/Scripts.txt'], 'Unknown');
const scriptValue = cp => {
    const script = scripts[cp];
    if (script === 'Greek' || script === 'Hebrew') {
        return script;
    }
    return ['Hiragana', 'Katakana', 'Han'].includes(script) ? 'Japanese' : 'Other';
};

const allowedOnly = 'Only code points `derivedProperty` allows have their own value.';
const tables = [
    {
        name: 'derivedProperty',
        comment: [
            "RFC 5892's derived property of every code point, computed by its section 3 (and checked against Unicode's",
            '`Idna2008.txt`).',
        ],
        values: derivedValues,
        ranges: encodeRanges(
            derivedValues,
            cp => derived[cp],
            () => true
        ),
    },
    {
        name: 'bidiClass',
        comment: [`Bidi_Class, for RFC 5893's Bidi rule. ${allowedOnly}`],
        values: bidiValues,
        ranges: encodeRanges(bidiValues, cp => bidiClass[cp], isAllowed),
    },
    {
        name: 'joiningType',
        comment: [
            "Joining_Type, for RFC 5892's ZERO WIDTH NON-JOINER rule (`U` for any type the rule doesn't name).",
            allowedOnly,
        ],
        values: joiningValues,
        ranges: encodeRanges(joiningValues, joiningValue, isAllowed),
    },
    {
        name: 'combiningMark',
        comment: [
            'General_Category Mark (`Mark`), and the marks whose Canonical_Combining_Class is Virama (`Virama`).',
            allowedOnly,
        ],
        values: ['Mark', 'None', 'Virama'],
        ranges: encodeRanges(['Mark', 'None', 'Virama'], markValue, isAllowed),
    },
    {
        name: 'script',
        comment: [
            "Script, as RFC 5892's contextual rules group it: Greek, Hebrew, and Hiragana, Katakana or Han (`Japanese`).",
            allowedOnly,
        ],
        values: ['Greek', 'Hebrew', 'Japanese', 'Other'],
        ranges: encodeRanges(['Greek', 'Hebrew', 'Japanese', 'Other'], scriptValue, isAllowed),
    },
].map(table => rangesExport(table));

const sourceList = Object.entries(sources)
    .map(([file, hash]) => ` * - \`${file}\`: \`${hash}\``)
    .join('\n');
const mapping = encodeMapping(files['idna/IdnaMappingTable.txt']);

// The mapping is wrapped as Biome formats it, so formatting leaves the signature valid
const content = `// ${signatureToken()} Generated by scripts/generate-idna-tables.mjs (nx run juniper-validator:generate-idna-tables). Do not edit.
/**
 * Unicode ${unicodeVersion} data for the \`idn-hostname\` and \`idn-email\` formats, from these files under
 * https://www.unicode.org/Public/${unicodeVersion}/ (with their SHA-256 hashes):
${sourceList}
 *
 * Each table is a string of base64 VLQ numbers, which \`unicode.ts\` decodes the first time it's used. A table of
 * \`ranges\` holds, for each range, its distance from the previous range's start times \`values.length\`, plus the index
 * in \`values\` of every code point up to the next range's start.
 */

export const unicodeVersion = '${unicodeVersion}';

${tables.join('\n\n')}

/**
 * UTS #46's mapping of \`mapped\` and \`ignored\` code points (see \`scripts/generate-idna-tables.mjs\` for its encoding).
 */
// eslint-disable-next-line @typescript-eslint/no-inferrable-types -- Typed \`string\`, so the declaration file doesn't repeat the table as a literal type
export const mapping: string =
    '${mapping}';
`;

await writeFile(outputPath, sign(content));
/* c8 ignore stop */ // eslint-disable-line capitalized-comments -- c8 reads its directive lowercase
