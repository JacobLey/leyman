---
"populate-files": minor
---

Object content is written as JSON indented by 2 spaces with a trailing newline, then formatted with the project's Biome or Prettier if either is installed. Without a formatter it used to be written minified with no trailing newline, so the output (and `check`) differed between machines with and without one. Files generated from objects without a formatter change once, the next time they are written, and `check` reports them until then.
