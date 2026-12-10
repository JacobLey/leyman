---
"xenever": patch
---

A `fixed` value of a union type is compared in the value space of the member type that reads it, as XSD compares values. Two values read by members of different primitive types are never equal: with `x.union([x.int(), x.float()])` and `fixed: '1'`, the float `1.0` no longer matches the int `1`, while a value an int member reads still matches a `fixed` value a decimal member reads, as in `x.union([x.int({ maxInclusive: 5 }), x.decimal()])`.

Durations are equal in identity constraints, `fixed` values and enumerations when their months and their seconds are, as XSD 1.1 defines and libxml2 compares them: `P1Y` and `P12M` are one value in a key, while `P1Y` and `P365D` stay distinct, as do `P400Y` and `P146097D`, and an enumerated `P11M` no longer matches `P10M31D`.
