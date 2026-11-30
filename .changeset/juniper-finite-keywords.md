---
"juniper": patch
---

Numeric keywords throw a `RangeError` naming the keyword for a value JSON Schema doesn't allow, as a method or a constructor parameter, where they used to write an invalid schema or silently leave the keyword out. `multipleOf` takes a finite number above 0 (`multipleOf(Infinity)` wrote `multipleOf: null`); `minimum`, `maximum` and their exclusive forms take a finite number (`minimum(NaN)` was dropped, `maximum(-Infinity)` wrote `maximum: null`); and `minLength`, `maxLength`, `minItems`, `maxItems`, `minContains`, `maxContains`, `minProperties` and `maxProperties` take a non-negative integer, of any size. A maximum of `Infinity`, or a minimum of `-Infinity`, still sets no limit.

This rejects calls that were accepted before, but each produced a schema that didn't say what was asked, so it ships as a fix.
