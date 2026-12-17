---
"lamassu": patch
---

Ships `WHY-LAMASSU.md` (the problem, the design decisions and their reasons, the leaks it can't close, and how it compares to other approaches) and links the new docs site pages. Corrects the README's `timestamptz` example (the translator sends the value plus one, `to_timestamp($1 / 1000.0)`), its advice for a Prisma create (`createManyAndReturn` with `skipDuplicates`, since a failed insert aborts a Postgres transaction), and the `Gate` doc comment, which said verdicts are memoized: a row is decided afresh each time.
