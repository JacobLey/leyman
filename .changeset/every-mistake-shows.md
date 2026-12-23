---
"genever": minor
---

Strict mode reports every mistake in one run, rather than the first. `GeneverStrictModeError` has them all as `violations`, and its message lists up to 20. Its constructor takes the violations.

`--allow-keyword markdownDescription` (or `allowKeywords: ['markdownDescription']`) allows an unknown keyword, once for each, so a schema with an editor's own keywords doesn't need `--no-strict`.

`--fetch-host example.com schema.json` no longer reads `schema.json` as another host.
