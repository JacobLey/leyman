---
"normalized-react-query": patch
---

The README notes that `infinite()` takes its type arguments as `<TParams, TData, TPageParam>` while the `Infinite` type takes `TPageParam` before `TData`, and that explicit type arguments to `resource()` leave the key typed `readonly unknown[]` unless it is given too. The Example no longer imports types it doesn't use.
