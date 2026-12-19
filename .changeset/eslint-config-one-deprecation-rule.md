---
"@leyman/eslint-config": patch
---

One rule reports a use of something deprecated, where up to three did. `@typescript-eslint/no-deprecated` stays on for TypeScript. `sonarjs/deprecation` is off: it reported the same uses through TypeScript's internal API, and missed re-exports and object literal properties. `import-x/no-deprecated` is off for TypeScript and on for JavaScript, which the typed rule can't check. An import of a deprecated name is no longer reported on its own line in TypeScript, only where the name is used. Drop `sonarjs/deprecation` from `eslint-disable` comments, which now report as unused.
