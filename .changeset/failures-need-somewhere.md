---
"idempotency-keys": minor
---

Breaking: `onError` is required. When a response can't be stored, its caller still gets it, but the key runs again once its lease runs out, and `onError` is the only thing that says so. It used to be ignored unless you passed one.

Report the error wherever your server's errors go:

```diff
-new IdempotencyKeys({ store })
+new IdempotencyKeys({ store, onError: error => console.error(error) })
```

`onError: () => {}` keeps ignoring it.
