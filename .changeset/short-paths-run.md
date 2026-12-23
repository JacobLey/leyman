---
"entry-script": patch
---

A script runs however it is named to Node.js. `node ./dist/cli` (without the extension) and `node ./dist` (a directory with an `index.js`) used to do nothing, and exit with code 0.
