---
"xenever": patch
---

A sequence, choice or `xs:all` of more than 22 elements type-checks, whether its schema is generated or written with the builders. TypeScript failed on one with "Type instantiation is excessively deep and possibly infinite", so the file generated for a Maven POM or a UBL invoice couldn't be compiled. Models of 500 elements now compile, and smaller ones take TypeScript less work than before.
