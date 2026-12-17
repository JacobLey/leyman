---
"@leyman/check-package": minor
---

The peer ranges check reads pnpm's `:peer` overrides (`"<dependency>><peer>:peer": "<range>"` in `overrides`), which pnpm 12.28 recommends over `peerDependencyRules`: a range one puts in place of the dependency's declared range, or a peer it removes with `-`, counts as declared, and is printed as a note like the allowed versions are.
