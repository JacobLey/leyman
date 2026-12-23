# readme-typecheck

Type-checks the TypeScript examples of a package's README against the package's own built types, as a consumer would compile them.

An example in a README drifts silently: a renamed option or a changed signature still reads fine on npm, and only fails for the reader who copies it. `readme-typecheck` compiles every `ts` (or `typescript`) block of the README in the current directory, each as a module of its own, and fails with the README's line and column of each error. An `import ... from '<package>'` resolves through the package's `exports` to its built `dist/`, exactly as a consumer's would, and any other import from the package's own `node_modules`, so a library an example uses is a `devDependency` of the package, never a faked type.

Here every package with a TypeScript block in its README or `UPGRADING.md` runs it as its `readme-typecheck` target, in `check:lint`. See the [nx-tasks-reference skill](../../.agents/skills/nx-tasks-reference/checks.md#readme-typecheck).

## Using it

```sh
readme-typecheck                    # ./README.md, and ./UPGRADING.md if there is one
readme-typecheck --readme OTHER.md  # only that file
```

Run it from the package's directory, after the package is built.

## Setup the reader doesn't see

An example often uses names the reader owns: their database client, their data. Declare them in a twoslash comment right above the fence, which GitHub and npm hide, rather than rewriting the example:

````md
<!-- twoslash
declare const db: Database;
-->

```ts
import { createCache } from 'my-package';

const cache = createCache({ db });
```
````

This is the same comment the docs site turns into twoslash setup for the pages it generates from Markdown, parsed by the same code ([`parseMarkdown`](./src/lib/markdown.ts)): it opens with a line that is exactly `<!-- twoslash` and closes with one that is exactly `-->`, indented like the fence in a list item, and nothing but blank lines may come between it and the fence. Its lines are compiled before the block's, and an error in them is located on their line.

An example that uses Node.js globals (`process`, `Buffer`) says so in its setup, with `/// <reference types="node" />`: no `@types` package is loaded otherwise, since a consumer of a browser-friendly package may have none.

## Directives

A twoslash comment holds at most one of:

- `// @errors: 2345 2554`: the block must fail with exactly these error codes, for an example of a mistake the types catch.
- `// @noErrors`: the block isn't checked at all. Use it only for code that can't compile by design (pseudo-code with `...`), and say why in the prose around it. The summary line counts these.

And any number of `// @filename: <name>` lines, each starting a file of its own beside the block (or under it: `helpers/database.ts`, for `import ... from './helpers/database.js'`), such as a `.d.ts` declaring a module the reader has. The block belongs to the last file named, so end with `// @filename: index.ts`:

````md
<!-- twoslash
// @filename: config.d.ts
declare module 'my-app/config' {
    export const databaseUrl: string;
}
// @filename: index.ts
-->

```ts
import { databaseUrl } from 'my-app/config';
```
````

Any other twoslash directive (`// ---cut---`) fails, as does a twoslash directive written in the block itself, where GitHub would show it. TypeScript's own comments (`// @ts-expect-error`) are just code.

Each block compiles as a program of its own, so one block's setup, globals included, never reaches another.

## What it checks with

[`compilerOptions`](./src/lib/check.ts): strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `NodeNext` modules, the `ESNext` and `DOM` libraries, no `types`, and `verbatimModuleSyntax`, so an example imports a type with `type` and also runs in Node.js, which strips types without telling which imports are types.

Only `ts` and `typescript` blocks are compiled. TypeScript labelled another way (`mts`, `TypeScript`, `ts{1}`), or in a blockquote, fails rather than goes unchecked. A `js` block is a file some tool loads (an `eslint.config.js`), a `tsx` block would need a JSX runtime and its types chosen per package, and neither has a consumer compiling it as TypeScript; label a block by what it is, and it is checked when that is TypeScript.

A package's upgrade notes, in an `UPGRADING.md` beside the README, are checked the same way.

It fails when no file it checks has a TypeScript block, so a package doesn't keep a target that checks nothing.
