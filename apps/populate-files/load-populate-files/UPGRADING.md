# Upgrading load-populate-files

## 3.0

The changes are in order of how easy each is to miss. 3.0 also runs on populate-files 3.0, whose [UPGRADING.md](https://github.com/JacobLey/leyman/blob/main/apps/populate-files/ts/UPGRADING.md) covers what your config module may pass.

### An unknown field of an entry fails

An entry of the config module with a field other than `filePath`, `content`, `signed` and `manifestInputs` fails with a `LoadPopulateFilesError` that names the entry and the field. It used to be ignored, so `sign: true` in place of `signed: true` wrote an unsigned file, which later runs overwrote with any edits in it.

This is for you if an entry has a typo, or a field of your own, such as a description. Correct the name, or leave the field out. A note about an entry can be a comment.
