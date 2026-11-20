---
"@leyman/framework": patch
---

The `versions` check orders versions by semver precedence, so a prerelease counts as older than its release (`1.0.0-next.1` installed with `1.0.0` on npm is now reported), and prerelease identifiers compare as semver says rather than as text.
