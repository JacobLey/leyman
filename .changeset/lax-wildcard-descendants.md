---
"xenever": minor
---

A lax wildcard validates an element it has no declaration for, and no `xsi:type`, as `xs:anyType`, as XSD's lax assessment does, so the declared elements and attributes inside it are validated, however deep and whatever namespaces the wildcard allows. So is an element a wildcard matches whose `xsi:type` names `xs:anyType`. Both left what the element held unvalidated, so a document XSD rejects could parse. Element wildcards take the new `anyType` option, a function returning `xs:anyType`, which `loadXsd` and the CLI fill in; generated files now declare `xs:anyType` once, as the const `AnyType`. Without `anyType`, such an element and its content stay unvalidated.

A wildcard with `processContents: 'skip'` validates nothing, so it throws `XeneverInvalidSchemaError` if given `declarations` (element or attribute wildcard), `types` or `anyType`, where it ignored them. `loadXsd` never gives a skip wildcard any of them.
