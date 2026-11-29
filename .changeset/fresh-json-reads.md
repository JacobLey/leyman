---
"find-import": patch
---

A `.json` file is read from disk and parsed on every call, rather than imported through the module cache, so a later call sees an edit to the file and each call gets an object of its own. The README now says that JS files are cached by Node.js' module loader.
