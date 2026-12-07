---
"genever": patch
---

A loaded file whose `$id` is the URL of another file loaded, or of the input, throws a `GeneverLoadError`, as two schemas can't identify as the same URI (JSON Schema 2020-12 §9.1.2). It was read as the other file, so its own schema was dropped without a word. A file reached by two URLs, such as through a redirect, is still one type.
