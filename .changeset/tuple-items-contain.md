---
"juniper-arbitrary": patch
---

`contains` is generated wherever a matching item can go. A tuple's own items now count, and several `contains` (from `allOf`) each get an item of their own where no single one matches them all. `tupleSchema().prefixItem(stringSchema()).contains(stringSchema())` threw `Nothing can match this schema`, though `['x']` does. Building only throws that when one `contains` can't be satisfied at all. The seeds of arrays with both `prefixItems` and `contains` give other values than before.
