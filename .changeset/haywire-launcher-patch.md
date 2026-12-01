---
"haywire-launcher": patch
---

- Lower the peer ranges to the oldest versions tested: `haywire` `^2.0.0` and `entry-script` `^3.0.0 || ^4.0.0`.
- `getOriginal()` is typed as what the container builds for the launched id (the entry class's instance when launched with a class) rather than `Main`. `WrapperMain` takes that type as an optional type parameter.
