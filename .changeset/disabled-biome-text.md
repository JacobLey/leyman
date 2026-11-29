---
"format-file": patch
---

`formatText` returns the text unchanged when Biome's config turns formatting off for its language (such as `json.formatter.enabled: false`), instead of rejecting with `Biome failed to format`. Any other Biome failure still rejects.
