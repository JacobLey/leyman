# Upgrading barrelify

## 3.0

The changes are in order of how easy each is to miss.

### A line that barrelify doesn't write fails

Everything below the marker of a barrel is replaced. A line that barrelify doesn't write itself, such as `export const version = 1;`, `export { default as Foo } from './foo.js';` or a comment, used to be erased with it. barrelify now fails, naming each file and line, before writing anything.

This is for you if you added the marker to an `index.ts` that has more in it than `export * from` lines, or you relied on barrelify to clean up a barrel, such as one left with the markers of a merge conflict. Move what you want to keep to another file in the directory, which the barrel then exports, and delete the rest. To keep the file as it is, remove the marker and maintain it by hand.

Barrels that an earlier version wrote are accepted, and so is an export of a file that is gone, which is just removed. A type-only export with double quotes or without a semicolon, as a formatter may write it, now stays type-only. It used to become `export *`.
