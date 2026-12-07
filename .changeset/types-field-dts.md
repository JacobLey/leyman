---
"@leyman/check-package": patch
"@leyman/framework": patch
"aws-emulator-launch": patch
"barrelify": patch
"constant-consistent-hash": patch
"default-import": patch
"entry-script": patch
"enum-to-array": patch
"find-import": patch
"genever": patch
"haywire-launcher": patch
"idempotency-keys": patch
"iso-crypto": patch
"juniper": patch
"juniper-arbitrary": patch
"juniper-validator": patch
"lease-cache": patch
"lifecycle-planner": patch
"normalized-react-query": patch
"parse-cwd": patch
"pg-dolly": patch
"pg-dolly-schema": patch
"punycode-esm": patch
"static-emitter": patch
"unknown-error": patch
"weighted-rendezvous-hash": patch
"xenever": patch
---

`package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
