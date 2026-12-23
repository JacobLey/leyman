---
"barrelify": major
---

A barrel with a line that barrelify doesn't write itself, such as `export const version = 1;`, `export { default as Foo } from './foo.js';` or a comment, fails and names each file and line. It used to be erased when the barrel was written. Move the line to another file in the directory, which the barrel then exports, or remove the marker to maintain the file by hand. An export of a file that is gone is still just removed.

`export type * from "./foo.js"`, with double quotes or without a semicolon, now stays type-only. It used to become `export *`.
