---
"genever": minor
---

In OpenAPI, a `discriminator`'s `mapping` narrows its union. Each `oneOf` or `anyOf` branch the `mapping` names gets the values mapped to it, as `Cat & { petType: "cat" }`, where its property is a plain `string`, or an `enum` with other values too. Checking `petType` then tells the branches apart.

The result can be narrower than what a validator accepts, which no other type is: a `Cat` whose `petType` isn't a mapped value passes validation, as `discriminator` is only a hint to a validator, but isn't in the type. Nothing changes for a branch the `mapping` doesn't name, or in plain JSON Schema.
