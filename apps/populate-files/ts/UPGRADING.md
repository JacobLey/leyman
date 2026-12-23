# Upgrading populate-files

## 3.0

The changes are in order of how easy each is to miss.

### Object content that JSON would lose fails

Object content rejects with a `TypeError` when JSON would lose part of it. The error names the file and says where the value is, such as `content.servers[1].port`.

This is for you if a file holds `{}` where you passed a `Map`, a `Set`, a `Blob` or a promise, or `null` where you passed `NaN` or an `undefined` item of an array. Functions, errors, typed arrays, and other instances of a class with no properties of their own fail too. [Object content](https://www.npmjs.com/package/populate-files#object-content) in the README lists what is refused.

Convert the value to what the file should hold. To write what 2.x did, pass `JSON.stringify(content, null, 2)` as the content. It isn't formatted with your project's config then, since it is a string.

### `clean` with `populateFile`, and `manifestInputs` without a `manifest`, fail

Both did nothing, and are now a `TypeError`.

`populateFile` never removed a file, as it doesn't know which others to keep. If you passed it `clean` (or `unsafeCleanUnlisted`), leave the option out, or write the files with one call to `populateFiles`, which does remove the ones that are no longer generated.

`manifestInputs` are only recorded in a manifest. If a file has them and the call has no `manifest` option (`--manifest`), pass one, or leave them out.
