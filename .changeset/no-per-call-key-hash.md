---
"normalized-react-query": minor
---

Options passed to one call (every hook, `query()`, `prefetchQuery()`, `ensureQueryData()`, `link()` and their infinite counterparts) no longer accept `queryHash`, `queryKeyHashFn` or `_defaulted`, and drop them if passed anyway (from JavaScript, or as `undefined` without `exactOptionalPropertyTypes`). Each one stored the call's data under a hash that every other lookup of the same params missed: `getQueryData` returned `undefined`, the next `query()` fetched again, and writes went to a different entry. Even `queryKeyHashFn: undefined` did, by replacing the client's `queryKeyHashFn`. A custom `queryKeyHashFn` still works on the `QueryClient`, through `defaultOptions` or `setQueryDefaults`, which every lookup reads.
