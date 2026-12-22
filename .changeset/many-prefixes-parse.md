---
"xenever": patch
---

Reading a document takes time in proportion to its size however many namespaces it declares. Each declaration copied all of those in scope, so 16,000 of them, a document of 320 KB, took over 5 seconds. The `inScopeNamespaces` of an `XmlNode` is now built when it is first read, so it is a getter, still enumerable, and `JSON.stringify` still includes it.
