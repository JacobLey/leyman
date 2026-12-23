---
"pg-dolly-schema": patch
---

When it can't reach the server, or is refused, the CLI says which server and why, rather than printing a stack trace that doesn't mention `DATABASE_URL`.
