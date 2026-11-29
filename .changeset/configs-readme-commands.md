---
"@leyman/configs": patch
---

The README's commands work as written: a `.c8rc.json` extends `./node_modules/@leyman/configs/c8rc.json` by its path (c8 failed with `ENOENT` on the package name), the SWC command passes `--strip-leading-paths` so the JavaScript lands beside the declarations, and the install section names the `typescript` package to install.
