---
"@leyman/nx-plugin": minor
---

`leyman-biome-format` only formats with the new `--write` flag. Without it, the command changes nothing, and fails if a file isn't formatted. It used to format on your machine and check in CI. The `biome` target the plugin writes still does both, and now says so itself: `leyman-biome-format $(test -n "$CI" || echo --write)`. Run the `targets` executor again to update it.
