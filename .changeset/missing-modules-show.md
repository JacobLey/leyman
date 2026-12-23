---
"@leyman/check-package": minor
---

Reports a module that the published JavaScript or `.d.ts` files import, but that isn't there once the package is installed: a package only in `devDependencies`, or a relative file that `files` leaves out. Both work in the workspace, so nothing noticed until a user installed it. It follows the imports from the entry points, and leaves out modules that may be missing, such as one loaded in a `try` with a `catch`.
