---
"xenever": minor
---

Accept the length facets (`length`, `minLength` and `maxLength`) on QNames, which threw `XeneverUnsupportedError`. Every value passes them, as XSD 1.0 deprecates them there and makes any QName facet-valid ([Part 2 §4.3.1.3](https://www.w3.org/TR/xmlschema-2/#cvc-length-valid)). Their values are still checked: `length` can't be combined with `minLength` or `maxLength`, and in an XSD a restriction can't loosen its base's.
