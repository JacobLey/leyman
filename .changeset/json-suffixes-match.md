---
"genever": minor
---

`OperationInput`, `OperationResult` and `OperationRequest` have the body of any JSON media type: `application/json` with parameters, such as `; charset=utf-8`, and those with a `+json` suffix, such as `application/problem+json` and `application/vnd.api+json`. They only read `application/json`, so a problem response's `body` was `undefined`, and a required body of another type could be left out.
