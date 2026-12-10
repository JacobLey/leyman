---
"xenever": minor
---

Support enumerations of binary values, QNames and unions, and of lists of them, which threw `XeneverUnsupportedError`. They compare values rather than text, so they don't narrow the value's type: a binary value matches by its octets (`0a` matches an enumerated `0A`), a QName by namespace name and local name, and a union value in the value space of the member that reads it, so the int `1` and the float `1.0` never match while the int `1` and the decimal `1.0` do. A QName in an enumeration resolves against the type's new `namespaces` facet (prefix to namespace name, `''` for the default namespace), as a `default` does against its declaration's `namespaces`: `x.qname({ enumeration: ['p:item'], namespaces: { p: 'urn:shop' } })`. `loadXsd` and the CLI fill it in from the namespaces in scope where each value is written, and throw `XeneverUnsupportedError` for enumeration values of one restriction that bind one prefix to different namespaces.
