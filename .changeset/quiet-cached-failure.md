---
"haywire": patch
---

Fix an unhandled rejection when an async binding cached by its scope (`singletonScope`, `requestScope` and the other caching scopes), or a dependency of one, fails. The failure was reported to the request, but also crashed the process with an unhandled rejection when no other request was waiting for the same value. It is now only reported to the requests waiting for it.
