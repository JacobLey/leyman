---
"@leyman/check-package": minor
---

Check each peer range against the runtime dependencies that peer the same package. A peer range that allows a version outside the range one of the package's dependencies (`dependencies`, peers, optional) declares for that peer is a problem naming both ranges, so a `typescript: *` beside typescript-eslint's `>=4.8.4 <6.1.0` fails. The ranges are read from the packed `package.json`, with `workspace:` and `catalog:` versions resolved, and each dependency's from its installed copy. A workspace dependency's installed copy is its source, so its `workspace:` ranges are resolved as pnpm publishes them: `workspace:^1.2.3` as `^1.2.3`, and `workspace:^`, `workspace:~` and `workspace:*` as `^`, `~` or exactly the version of the peer installed beside it.

With pnpm, a version `peerDependencyRules.allowedVersions` allows for exactly that dependency and peer (`"<dependency>><peer>": "<range>"`) counts as declared. Each range it settles is printed as a suggestion naming the dependency, its declared range and the allowed versions, so the exception stays visible.
