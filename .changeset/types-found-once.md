---
"xenever": patch
---

Loading an XSD no longer takes the square of its number of types. To find which types an `xsi:type` may select, every element's type was compared with every other type. An XSD of 3,000 types that took 1 to 2.5 seconds now takes under half a second.
