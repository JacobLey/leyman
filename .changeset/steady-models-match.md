---
"xenever": patch
---

A schema no longer keeps more in memory the more documents it reads. It remembered every element name it met, those of documents it rejected and those a wildcard matched among them, and every order the children of an `xs:all` came in, so an application reading documents from outside grew with what they sent: 300,000 unknown names took 80 MB. What it remembers now depends on the schema, with a bound on the rest.

The first document of a schema with a long `xs:sequence` of optional elements is read much sooner: 1,000 of them take about 40 ms rather than seconds.
