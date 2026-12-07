<div style="text-align:center">

# punycode-esm

ESM and TypeScript port of the punycode.js library.

[![npm package](https://badge.fury.io/js/punycode-esm.svg)](https://www.npmjs.com/package/punycode-esm)
[![License](https://img.shields.io/npm/l/punycode-esm.svg)](https://github.com/JacobLey/leyman/blob/main/tools/punycode-esm/LICENSE)

</div>

[punycode.js](https://github.com/mathiasbynens/punycode.js) by Mathias Bynens converts Unicode domain names to and from Punycode (`mañana.com` and `xn--maana-pta.com`). Native ESM projects and TypeScript with `moduleResolution: nodenext` can have trouble importing it, so `punycode-esm` is a port of it written in TypeScript and published as ESM. The logic is the same as punycode.js (currently in sync with v2.3.1), except for an email address with more than one `@` and which error is reported for several invalid labels (see [Migrating from punycode.js](#migrating-from-punycodejs)).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [Migrating from punycode.js](#migrating-from-punycodejs)
- [API](#api)
  - [encode](#encodestring)
  - [decode](#decodestring)
  - [toASCII](#toasciistring)
  - [toUnicode](#tounicodestring)
  - [ucs2Decode](#ucs2decodestring)
  - [ucs2Encode](#ucs2encodecodepoints)
- [Credit](#credit)

## Install

```sh
npm i punycode-esm
```

## Example

```ts
import { toASCII, toUnicode } from 'punycode-esm';

// encode domain names
toASCII('mañana.com');  // 'xn--maana-pta.com'
toASCII('☃-⌘.com');    // 'xn----dqo34k.com'

// decode domain names
toUnicode('xn--maana-pta.com'); // 'mañana.com'
toUnicode('xn----dqo34k.com');  // '☃-⌘.com'
```

## Usage

`punycode-esm` is an ESM module, for Node.js 22.12 or later. It must be `import`ed. To load from a CJS module, use dynamic import: `const { encode } = await import('punycode-esm')`.

Functions throw `RangeError` for malformed Punycode: `decode` and `toUnicode` for input that is not ASCII (`Illegal input >= 0x80 (not a basic code point)` before the last `-`, `Invalid input` after it), is not valid Punycode (`Invalid input`), or needs wider integers than JavaScript numbers hold (`Overflow: input needs wider integers to process`); `encode` and `toASCII` for the overflow case only. `toASCII` and `toUnicode` only convert labels, and do none of the other IDNA processing: no case folding, no Unicode normalization and no length checks. They split on `.` and the other full-stop characters `。`, `．` and `｡` (all written as `.` in the result), and only recognize the lowercase `xn--` prefix.

In an email address, everything up to the first `@` is the local part, left as it is, and the rest is the domain. That differs from punycode.js when there's more than one `@`: it keeps only what's between the first and second `@` as the domain, and drops the rest.

<!-- twoslash
import { toASCII } from 'punycode-esm';
-->

```ts
toASCII('a@b@c.ñ'); // 'a@b@c.xn--ida', where punycode.js returns 'a@b'
```

## Migrating from punycode.js

The functions are named exports, and there is no default export, so replace `punycode.toASCII(...)` with an `import { toASCII } from 'punycode-esm'`. The `ucs2` namespace and `version` change too:

| punycode.js                    | punycode-esm           |
| ------------------------------ | ---------------------- |
| `punycode.ucs2.decode(string)` | `ucs2Decode(string)`   |
| `punycode.ucs2.encode(codes)`  | `ucs2Encode(codes)`    |
| `punycode.version`             | none (it ports v2.3.1) |

The results are the same as punycode.js's, apart from these:

- An email address with more than one `@` keeps everything after the first, as described in [Usage](#usage).
- When several labels are invalid, the error is for the first one, where punycode.js reports the last (it maps labels from the end). Both throw a `RangeError`, so only the message can differ: `toUnicode('xn--\u0080-.xn--\u200D')` throws `Illegal input >= 0x80 (not a basic code point)`, and punycode.js `Invalid input`.

Neither is a drop-in replacement for the [UTS 46](https://www.unicode.org/reports/tr46/) processing browsers and Node.js's [`url.domainToASCII`](https://nodejs.org/api/url.html#urldomaintoasciidomain) do:

- No case folding or normalization: `toASCII('Ünïcode.COM')` is `'xn--ncode-1pa8k.COM'`, where `domainToASCII` gives `'xn--ncode-cta3g.com'`. If the result is a lookup key, map the domain first (or use `domainToASCII` where it's available), or two spellings of one domain get different keys.
- A label whose Punycode starts with its delimiter, like `xn---ls8h`, is invalid: with no basic code points before it, the `-` is read as a digit, which it isn't ([RFC 3492, section 6.2](https://www.rfc-editor.org/rfc/rfc3492#section-6.2)). `toUnicode` throws `Invalid input`, as punycode.js does, where `url.domainToUnicode` decodes it to `💩` (whose Punycode is `xn--ls8h`).

## API

### `encode(string)`

Converts a string of Unicode symbols (a single domain label) to a Punycode string of ASCII-only symbols.

**Parameters**

| Parameter | Type     | Default | Description                                 |
| --------- | -------- | ------- | ------------------------------------------- |
| `string`  | `string` | —       | Required. A Unicode domain label (no dots). |

**Returns** `string` — the Punycode-encoded ASCII label.

<!-- twoslash
import { encode } from 'punycode-esm';
-->

```ts
encode('mañana'); // 'maana-pta'
encode('☃-⌘');   // '--dqo34k'
```

---

### `decode(string)`

Converts a Punycode string of ASCII-only symbols (a single domain label) to a string of Unicode symbols.

**Parameters**

| Parameter | Type     | Default | Description                                         |
| --------- | -------- | ------- | --------------------------------------------------- |
| `string`  | `string` | —       | Required. A Punycode-encoded ASCII label (no dots). |

**Returns** `string` — the decoded Unicode label.

<!-- twoslash
import { decode } from 'punycode-esm';
-->

```ts
decode('maana-pta'); // 'mañana'
decode('--dqo34k');  // '☃-⌘'
```

---

### `toASCII(string)`

Converts a Unicode domain name or email address to its Punycode (ASCII) representation. Only non-ASCII labels are converted; already-ASCII labels are left unchanged.

**Parameters**

| Parameter | Type     | Default | Description                                       |
| --------- | -------- | ------- | ------------------------------------------------- |
| `string`  | `string` | —       | Required. A Unicode domain name or email address. |

**Returns** `string` — the ASCII-compatible encoding of the domain or email.

<!-- twoslash
import { toASCII } from 'punycode-esm';
-->

```ts
toASCII('mañana.com');                     // 'xn--maana-pta.com'
toASCII('☃-⌘.com');                       // 'xn----dqo34k.com'
toASCII('джумла@джpумлатест.bрфa');        // 'джумла@xn--p-8sbkgc5ag7bhce.xn--ba-lmcq'
```

---

### `toUnicode(string)`

Converts a Punycode domain name or email address to Unicode. Only Punycode-encoded labels (prefixed with `xn--`) are converted; others are left unchanged.

**Parameters**

| Parameter | Type     | Default | Description                                        |
| --------- | -------- | ------- | -------------------------------------------------- |
| `string`  | `string` | —       | Required. A Punycode domain name or email address. |

**Returns** `string` — the Unicode representation of the domain or email.

<!-- twoslash
import { toUnicode } from 'punycode-esm';
-->

```ts
toUnicode('xn--maana-pta.com');                          // 'mañana.com'
toUnicode('xn----dqo34k.com');                           // '☃-⌘.com'
toUnicode('джумла@xn--p-8sbkgc5ag7bhce.xn--ba-lmcq');   // 'джумла@джpумлатест.bрфa'
```

---

### `ucs2Decode(string)`

Creates an array of Unicode code point values from a string. Surrogate pairs (as used internally by JavaScript's UCS-2 encoding) are combined into a single code point, matching UTF-16 semantics.

**Parameters**

| Parameter | Type     | Default | Description                       |
| --------- | -------- | ------- | --------------------------------- |
| `string`  | `string` | —       | Required. A UCS-2 encoded string. |

**Returns** `number[]` — array of Unicode code point integers.

<!-- twoslash
import { ucs2Decode } from 'punycode-esm';
-->

```ts
ucs2Decode('abc');           // [0x61, 0x62, 0x63]
ucs2Decode('\uD834\uDF06');  // [0x1D306]
```

---

### `ucs2Encode(codePoints)`

Creates a string from an array of Unicode code point values.

**Parameters**

| Parameter    | Type                | Default | Description                                     |
| ------------ | ------------------- | ------- | ----------------------------------------------- |
| `codePoints` | `readonly number[]` | —       | Required. Array of Unicode code point integers. |

**Returns** `string` — the UCS-2 encoded string.

<!-- twoslash
import { ucs2Encode } from 'punycode-esm';
-->

```ts
ucs2Encode([0x61, 0x62, 0x63]); // 'abc'
ucs2Encode([0x1D306]);          // '\uD834\uDF06'
```

## Credit

This is a direct ESM/TypeScript port of [punycode.js](https://github.com/mathiasbynens/punycode.js) by [Mathias Bynens](https://mathiasbynens.be/). The logic is identical, but for the differences in [Migrating from punycode.js](#migrating-from-punycodejs); this package exists for compatibility with TypeScript `moduleResolution: nodenext` and pure-ESM projects. Logic is in sync with `punycode` v2.3.1.

- Original npm package: [`punycode`](https://www.npmjs.com/package/punycode)
- Original GitHub repository: [mathiasbynens/punycode.js](https://github.com/mathiasbynens/punycode.js)
