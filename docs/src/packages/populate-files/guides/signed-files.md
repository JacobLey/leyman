---
description: Sign generated files so hand edits fail the next run, and leave manual sections for people to edit.
---

# Signed files

A generated file is regenerated on every run, so a hand edit to it is lost silently, or, with `check`, fails CI without saying why. Set `signed: true` to sign the file instead, so populate-files can tell a stale file from an edited one:

```ts
import { populateFile } from 'populate-files';

await populateFile(
    {
        filePath: './src/version.ts',
        content: "export const version = '1.2.3';\n",
        signed: true,
    },
    { check: false }
);
```

```ts
// @generated-signature v1:… Generated file. Do not edit outside of manual sections.
export const version = '1.2.3';
```

The first line holds a [`generated-signature`](/packages/generated-signature/) token: a hash of the rest of the file. It is written with the file's comment syntax, found from its extension (see [supported files](/packages/generated-signature/reference/api#commentstyle-filepath)). Signed content must be a string.

## What a run checks

Before overwriting a signed file that exists, populate-files checks it was written by populate-files and not changed since:

| The existing file                                         | Result                                                                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Has a valid signature                                     | Overwritten, keeping its [manual sections](#manual-sections).                                                                                  |
| Was edited outside its manual sections                    | `PopulateFilesOwnershipError`, reason `'edited'`.                                                                                              |
| Has no signature                                          | `PopulateFilesOwnershipError`, reason `'not-owned'`: it may be a handwritten file.                                                             |
| Has [merge conflicts](#merge-conflicts)                   | Overwritten, if both sides are signed. If a manual section differs between them: `PopulateFilesOwnershipError`, reason `'conflicted-section'`. |
| Has a broken signature or section markers, or isn't UTF-8 | `PopulateFilesOwnershipError`, reason `'malformed'`.                                                                                           |

These fail with or without `check`, so an edit fails locally and in CI instead of being lost. Move the change into the generator, or into a manual section, and regenerate. To discard the edit, pass `force: true` (`--force`) once.

`force` is also how to start signing a file that already exists unsigned, since the first signed run would otherwise fail with `'not-owned'`.

## Manual sections

Mark a region that people may edit with `manualSection()`. Its content is left out of the signature, and kept when the file is regenerated:

```ts
import { manualSection } from 'generated-signature';
import { populateFile } from 'populate-files';

const filePath = './src/client.ts';

await populateFile(
    {
        filePath,
        content: `export class Client {
    readonly baseUrl = 'https://api.example.com';

${manualSection({ id: 'methods', indent: '    ', filePath, body: '// Add your own methods here' })}
}
`,
        signed: true,
    },
    { check: false }
);
```

```ts
// @noErrors
// @generated-signature v1:… Generated file. Do not edit outside of manual sections.
export class Client {
    readonly baseUrl = 'https://api.example.com';

    // @manual-start methods
    // Add your own methods here
    // @manual-end methods
}
```

`body` is the content until someone edits it. Add `generated-signature` as a dependency of the generator to import `manualSection`.

On each run, each section's content is taken from the existing file, matched by `id`, so the generator can change everything around it. A section the generator no longer writes fails the run with reason `'orphaned-section'` if someone wrote anything in it, so their code isn't dropped. Rename it back, move the code, or pass `force` to drop it.

`check` compares the result after merging, so a file whose manual sections were edited is still up to date.

## Merge conflicts

When a merge or a rebase leaves conflicts in a signed file, resolve the files it is generated from, generate it again, then `git add` it. There is no need to resolve the signed file itself, or to pass `force`:

- Conflicts outside its manual sections go away, since that text is written again.
- A manual section is kept when it is the same on both sides, or only one side has it.
- A manual section that differs between the sides fails with reason `'conflicted-section'`, and writes nothing. Resolve the conflict in that section only, and run it again. Passing `force` instead would discard what both sides wrote in it.

Both sides must be signed. When one isn't, such as a handwritten file that another branch started generating, it is refused, with reason `'edited'`, or `'malformed'` when Git also shows the common ancestor (the `diff3` and `zdiff3` styles).

If you already resolved the whole file by hand, its signature may no longer match, which also fails with reason `'edited'`. Then pass `force` once: with no conflicts left, it keeps your manual sections.

Text outside the manual sections belongs to the generator, so an edit there doesn't survive the conflict. Checking files on every branch finds such an edit before it is merged.

A [manifest](/packages/populate-files/guides/manifest#merge-conflicts), and the unsigned files it lists, are generated again too. Without a manifest, an unsigned file is always overwritten.

## Your own header

A generator that already writes a header comment can put the token in it, instead of a separate first line. `sign()` fills in a token that is already there:

```ts
import { signatureToken } from 'generated-signature';
import { populateFile } from 'populate-files';

await populateFile(
    {
        filePath: './src/routes.ts',
        content: `// Generated by my-router. ${signatureToken()}\nexport const routes = ['/'];\n`,
        signed: true,
    },
    { check: false }
);
```

## Catch edits in the editor

populate-files only notices an edit on its next run. The [ESLint rule](/packages/generated-signature/guides/eslint) reports it as soon as the file is saved:

```js
// eslint.config.js
import generatedSignature from 'generated-signature/eslint';

export default [generatedSignature.configs.recommended];
```

## Files without comments

JSON can't hold a comment, so it can't be signed, and `signed: true` on a new `.json` file fails with `GeneratedSignatureCommentStyleError`. Record it in a [manifest](/packages/populate-files/guides/manifest) instead, which keeps its hash in a separate file.
