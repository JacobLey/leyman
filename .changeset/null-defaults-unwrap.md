---
"default-import": patch
---

A module whose default export is `null` or `undefined` (`export default null`, or a transpiled `exports.default = undefined`) is unwrapped to that value, as the return type already said, rather than returned as the whole module. The README's sample output for a TypeScript-transpiled module now matches what Node.js prints.
