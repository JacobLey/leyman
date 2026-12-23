---
"normalized-react-query": patch
---

The types of `queryFn` no longer promise a `queryClient` as its second argument, which was always `undefined`. The client is on the first one, as `context.client`.
