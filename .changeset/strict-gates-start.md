---
"lamassu": minor
---

`createGate` refuses an option it doesn't take, naming the one probably meant, and sources that are an instance of a class: its methods aren't own properties, so its loaders counted as missing and every row was hidden without an error. A row that has a column only by inheritance, such as a getter of its class, says so in its `LamassuRowError`.

The types of a fact's loader accept every encoding the gate takes, a `bigint` for an integer and a `bigint` or `Date` for a timestamp, and a row's `timestamp` may be a `bigint`.
