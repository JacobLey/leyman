---
"@leyman/check-package": minor
---

When every Node.js version `engines.node` allows can `require()` an ES module (`>=22.12.0`, or `^20.19.0`), no profile checks the `node10` resolution or reports a `require` that resolves to ESM, since CommonJS on that floor loads the package through `exports`. An ESM-only package with such a floor passes the default `strict` profile; the rest of `node16` CommonJS is still checked.
