---
"juniper-validator": patch
---

- Check only an object's own properties (Ajv's `ownProperties` is on by default), so `{}` no longer fails `properties: { constructor: ... }`. Pass `ownProperties: false` for the old behaviour.
- Accept a property in `properties` that a `patternProperties` pattern also matches, and a `required` property `properties` doesn't name. Pass `allowMatchingProperties: false` or `strictRequired: true` to restore those checks.
- The strict mode errors still on now say what to change.
- Lower the `juniper` peer range to `^2.4.0`, the oldest Juniper it is tested with.
