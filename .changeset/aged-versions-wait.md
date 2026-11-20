---
"@leyman/framework": minor
---

The `versions` check compares each installed framework package with the version `pnpm update --latest` would install today, rather than npm's `latest`. While `minimumReleaseAge` in `pnpm-workspace.yaml` (1440 minutes when unset, pnpm's default) holds `latest` back, that is the newest version old enough, chosen as pnpm 12 chooses it, and `minimumReleaseAgeExclude` is respected. A repository with the recommended 7-day setting no longer fails tier 1 for a week after each release. A `minimumReleaseAge` or `minimumReleaseAgeExclude` that pnpm rejects is reported as the check's problem.

**Breaking:** the check needs publish dates, so the API changed:

- `audit({ latestVersion })` is now `audit({ packument })`: a function from a package name to its packument (`Packument`: `dist-tags`, `versions` and `time`), or `undefined` when npm has none. `packument: false` skips the check, as `latestVersion: false` did.
- `npmLatestVersion(name)` is replaced by `npmPackument(name)`, which reads the full packument from npm's registry.
- `audit()` also takes `now`, in milliseconds since the epoch (default `Date.now()`), which `minimumReleaseAge` counts back from.

To migrate, pass `npmPackument` (or your own packument function) where you passed `npmLatestVersion`, and `packument: false` where you passed `latestVersion: false`. The CLI is unchanged.
