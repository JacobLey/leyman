---
"populate-files": patch
---

`clean` fails with a `GeneratedSignatureManifestError` that names the entry, removing nothing, when the manifest lists a file to remove that is outside of both its own directory and `targetDir`, by its path or through a link. `force` doesn't get past it. It removed any file the manifest named, so a bad merge or a pull request could have a run delete a file anywhere. If an earlier run wrote the file, to a sibling folder for example, remove it and its entry by hand.
