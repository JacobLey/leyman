---
"find-import": patch
---

- A `.json` file is read and parsed on every call rather than imported through the module cache, so a later call sees edits and each call gets its own object. JS files are still cached by Node.js.
