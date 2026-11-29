---
"juniper-arbitrary": minor
---

Draw strings with no other constraint mostly from printable ASCII, with control characters and any Unicode scalar value mixed in. Uniform scalar values are nearly all outside the Basic Multilingual Plane, so punctuation such as commas and quotes almost never turned up, and a codec that never escapes them passed. Generation is as fast as before. A seed still replays the same values, but they differ from those it gave before this release.
