---
"lamassu": minor
---

`buildPolicy` and `defineSchema` refuse a key they don't know, as a compile error and at run time. A misspelt list of deny rules (`denies: [...]`), or `rules` beside `transitions` in a write group, used to compile and leave those rules out of the policy, so rows they should have denied were allowed. The error is a `LamassuPolicyError` that points at the object and names the key probably meant: `may not have "denies" (did you mean "deny"?)`. `definePolicy` names it too.
