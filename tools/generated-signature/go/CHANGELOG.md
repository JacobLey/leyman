# generated-signature-go

## 0.4.0

- `ParseManifestSides` reads a manifest that may have merge conflicts, as Git leaves them, into both of its sides.

## 0.3.0

- `MergeSections` takes an existing file with merge conflicts, as Git leaves them. It keeps each manual section that is the same on both sides, or that only one side has. `MergeResult` has a new `Conflicts` field, with the ids of the sections that differ, for which `Text` has the generated body: check it before writing, as you do `Orphans`.
- A merge conflict in a manual section is malformed, with the new `ReasonMergeConflict`. `Verify` said such a file was valid, and `Sign` signed it. A conflict elsewhere between two signed versions of a file has this reason too, rather than `ReasonDuplicateSignature` or `StatusInvalid`.

## 0.2.0

- `.mdx` files are signed with an MDX comment (`{/* */}`), as MDX fails to compile with the HTML comment it got before. Files already signed still verify, and get the new comment when they are next generated.
- `.env` and names that start with `.env.` (like `.env.local`) are signed with `#`. So are `.dockerfile`, `.gql`, `.graphql`, `.hcl`, `.mk`, `.pyi`, `.tf` and `.tfvars` files, and `.dockerignore`, `.editorconfig`, `.prettierignore`, `CODEOWNERS` and `Containerfile`. `.dart` and `.proto` files are signed with `//`, and `.astro` and `.svelte` files with `<!-- -->`.
- The signature line goes after a Dockerfile's `# syntax=`, `# escape=` and `# check=` directives and a CSS `@charset`, which only work at the start of a file, and after a byte order mark.
- A byte order mark at the start isn't part of the hash. ESLint drops it when it reads a file, so its rule reported a signed file that has one as edited.

## 0.1.0

- First release: the Go implementation of generated-signature, held to the same test vectors as the TypeScript package.
