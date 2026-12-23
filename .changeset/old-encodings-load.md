---
"xenever": minor
---

XSDs are read in the encoding they are written in: by their byte order mark, else by the encoding their XML declaration names, else as UTF-8. They were always read as UTF-8, so a name or enumeration value with an accent in an ISO-8859-1 file was silently generated with a replacement character. Bytes that aren't of the encoding now throw `XeneverInvalidSchemaError`. The `readFile` option of `loadXsd` may return bytes too.

The new `decodeXml(bytes)` does the same for documents: `parse(decodeXml(await readFile('order.xml')), order)`.

The message of an error in the XML of an XSD no longer starts with "The schema is not well-formed XML:", which the rest of it says.
