---
"genever": minor
---

In OpenAPI, a `discriminator`'s `mapping` narrows its union. Each `oneOf` or `anyOf` branch the `mapping` names gets the values mapped to it, as `Cat & { petType: "cat" }`, where its property is a plain `string`, or an `enum` with other values too. Checking `petType` then tells the branches apart.
