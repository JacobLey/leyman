---
"lamassu": patch
---

`buildPolicy` refuses two `$.unsafeCode` rules of one name and function that declare different `columns` or `facts`. The document holds one declaration per name, so one of the two rules was run without the columns or facts it had declared.
