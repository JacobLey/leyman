---
"punycode-esm": patch
---

The README has a section on migrating from punycode.js: the `ucs2.decode`/`ucs2.encode` renames, no `version` and no default export, which error is reported when several labels are invalid, and how it differs from Node.js's `url.domainToASCII` (no case folding, and `xn---` labels are rejected per RFC 3492).
