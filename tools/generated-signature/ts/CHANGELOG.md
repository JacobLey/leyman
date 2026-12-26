# generated-signature

## 0.5.0

### Minor Changes

- f8f567d: `mergeSections()` takes an existing file with merge conflicts, as Git leaves them. It keeps each manual section that is the same on both sides, or that only one side has. The new `conflicts` of its result lists the ids of those that differ, for which the text has the generated body: check it before writing, as you do `orphans`.
- ed903da: `parseManifestSides()` parses a manifest that may have merge conflicts, as Git leaves them, into both of its sides.

### Patch Changes

- f8f567d: A merge conflict in a manual section makes a file malformed, with reason `'merge-conflict'`. `verify()` said such a file was valid, since manual sections aren't in the hash, and `sign()` signed it. A conflict anywhere else between two signed versions of a file has this reason too, rather than `'duplicate-signature'` or a status of `'invalid'`.

## 0.4.0

### Minor Changes

- 7544026: `.mdx` files are signed with an MDX comment (`{/* */}`), as MDX fails to compile with the HTML comment it got before. Files already signed still verify, and get the new comment when they are next generated.
  
  `.env` and names that start with `.env.` (like `.env.local`) are signed with `#`. So are `.dockerfile`, `.gql`, `.graphql`, `.hcl`, `.mk`, `.pyi`, `.tf` and `.tfvars` files, and `.dockerignore`, `.editorconfig`, `.prettierignore`, `CODEOWNERS` and `Containerfile`. `.dart` and `.proto` files are signed with `//`, and `.astro` and `.svelte` files with `<!-- -->`.
  
  The signature line goes after a Dockerfile's `# syntax=`, `# escape=` and `# check=` directives and a CSS `@charset`, which only work at the start of a file, and after a byte order mark.
  
  A byte order mark at the start isn't part of the hash. ESLint drops it when it reads a file, so its rule reported a signed file that has one as edited.

## 0.3.5

### Patch Changes

- e592faa: The README states the Node.js version it requires (22.13 or later).
- f9ac922: Type-check the README's examples against the package's types.

## 0.3.4

### Patch Changes

- 4de8746: - Lower the optional `eslint` peer range to `^10.0.0`, the oldest ESLint 10 its rules are tested with.

## 0.3.3

### Patch Changes

- ff005f4: `serializeManifest` writes paths and inputs in UTF-16 code unit order, as the Go implementation does. Integer-like keys such as `9` and `10` came first, in numeric order, and an entry given with `inputs` before its `hash` was written in that order.

## 0.3.2

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 0.3.1

### Patch Changes

- 3b36dd0: The package's repository directory is now `tools/generated-signature/ts`, beside the Go implementation and the shared test vectors.

## 0.3.0

### Minor Changes

- ee0b74b: Update dependencies: @tanstack/react-query@5.105.0, eslint@10.14.0, globals@17.13.0, @typescript-eslint/eslint-plugin@8.72.1, @typescript-eslint/parser@8.72.1, @typescript-eslint/utils@8.72.1, eslint-plugin-regexp@3.3.2.

## 0.2.0

### Minor Changes

- 8461cca: Supports Node.js 22.13 and later: `engines.node` is now `>=22.13.0`, down from `>=24`, the oldest version ESLint supports: juniper and generated-signature have it as an optional peer dependency, for their ESLint rules, and juniper-arbitrary and juniper-validator follow juniper.

## 0.1.3

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 1e84296: List the comment syntax of each file type, the ESLint peer range and rule configuration, and the `verifyManifestEntry` content type in the README.

## 0.1.2

### Patch Changes

- ea484ef: The ESLint rule's documentation link points at the docs site's new address, under `/packages/`. The old address redirects there.

## 0.1.1

### Patch Changes

- 16c11b8: `sign()` inserts the signature line after Markdown front matter (a leading `---` block, in files with `<!-- -->` comments), instead of above it, which stopped the front matter being read.

## 0.1.0

### Minor Changes

- d8aecec: Add the `generated-signature/eslint` entry point, an ESLint plugin with a `valid` rule that reports files edited outside their manual sections. `eslint` is an optional peer dependency, and the main entry point never loads the plugin.
- 5018ce7: New package: sign generated files with a `@generated-signature` token, verify them without running the generator, and keep manual sections that are excluded from the signature and carried over on regeneration.
- d4d116d: Add manifest helpers for generated files that can't carry a token (e.g. JSON): `contentHash`, `verifyManifestEntry`, `parseManifest` and `serializeManifest`.

### Patch Changes

- c6893ec: The `generated-signature/valid` rule's documentation link now points to its page on the docs site.
