---
"genever": patch
---

- An object of only its declared properties (`additionalProperties: false`, or a `const` or `enum` object) keeps an `allOf` or a neighbouring `anyOf` closed, so another member's `additionalProperties: true` no longer allows keys it rejects.
- A `dependentRequired` (or array `dependencies`) naming a property twice requires it once, instead of writing a duplicate property TypeScript rejects.
- A `not` narrows a type only by a schema genever types exactly (`type`, `const`, `enum`, `nullable`, annotations). A `not` of an approximated schema, such as `oneOf`, `if` or a `$ref`, leaves the type as it is.
- A `patternProperties` index signature keyed by any string gives way to the `additionalProperties` one, which TypeScript otherwise applied to every key, rejecting valid values.
- `patternProperties` and `additionalProperties` that both allow any value under any key give one `[key: string]: unknown` index signature, instead of a duplicate TypeScript rejects.
- The CLI prints a failure the user caused (an invalid schema, unreadable input, an edited output, a bad `--typed-min-items` or `--fetch-host`, a failed `--ci` check) without a stack trace, and exits with code 1.
