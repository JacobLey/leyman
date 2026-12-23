---
"xenever": minor
---

Schemas of real size generate a TypeScript file that is about as large as they are, and that TypeScript can check. A type or list used in several places was printed in each of them, one inside another, so an XSD of 13 elements that hold each other gave a file of 1.1 MB, and 40 ran out of memory. The same two now give 17 KB and 130 KB.

- An anonymous type used in more than one place, such as that of a global element others refer to, gets a type and a const of its own, named after the first element or attribute that has it. An anonymous type that contains itself through a named group no longer throws `XeneverUnsupportedError`.
- So do the types derived from one (`derivedFromBase`, and `AnyBase` for the value), and the types and declarations wildcards validate against.
- The const of each complex type is annotated with `x.ComplexOf`, whose value `x.Infer` now reads. Its key is `never` for a type without a name.
- Choices beside each other multiply: ten of three branches gave a file of 29 MB. Past 64 combinations, the value of a content model is now one object in which every key a choice may leave out is optional, in generated files and in `x.Infer` alike. A single choice of more than 64 branches is one too.
- Types may nest as deep as a schema likes. A chain of 800 types overflowed the stack, in `loadXsd` and in `parse`.

Regenerate your files to get the new output.
