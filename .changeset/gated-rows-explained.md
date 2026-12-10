---
"lamassu": minor
---

First release: an authorization gate that checks every row before the application sees it. Policies are plain data in a small closed language, written with a typed builder or imported from a file, and checked against a published JSON Schema. A gate loads the facts rules read in batches, tier by tier, only for rows that still need them; deny rules always win; and `explain` returns verdicts naming the deciding rule. It implements version 0.1 of the lamassu specification, over in-memory loaders.
