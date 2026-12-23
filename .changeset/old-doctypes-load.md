---
"xenever": minor
---

An XSD may have a DOCTYPE, as the W3C's schema of XML Signature does, which SAML and WS-Security schemas import. It is skipped, and nothing in it is read, expanded or fetched. What would then change the meaning of the schema fails: a reference to an entity it declares, a parameter entity reference, and a default for any attribute but a namespace declaration. Documents with a DOCTYPE are rejected as before.
