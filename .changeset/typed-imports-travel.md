---
"juniper": patch
---

Fix the README's examples, which failed when run by Node.js as TypeScript because they imported `SchemaType` without `type`.
