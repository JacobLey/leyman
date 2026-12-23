---
description: The errors lamassu throws, when each is thrown, what it carries, and which outcomes a call returns instead of throwing.
---

# Errors

Every error lamassu throws extends `LamassuError`, and each kind is the TypeScript form of an error kind of the [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md) (section 9). A mistake in the call is thrown. An answer the caller should act on, such as a write that is forbidden, is returned.

| Class                  | Kind               | Thrown when                                                                                        | Carries                               |
| ---------------------- | ------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `LamassuPolicyError`   | `shape`, `meaning` | a policy document isn't valid                                                                      | `kind`, `path`                        |
| `LamassuUsageError`    | `usage`            | a gate's options or a call's arguments aren't valid, or a required source is missing               | `cause`, for a cursor `open` threw on |
| `LamassuRowError`      | `row`              | a row you handed in lacks a column it needs, or holds a value of the wrong type                    | `resource`, `column`                  |
| `LamassuLoaderError`   | `loader`           | a loader, fetcher or `count` broke its contract                                                    | `loader`                              |
| `LamassuCodeRuleError` | `code-rule`        | a code rule returned something other than a boolean                                                | `resource`, `rule`                    |
| `LamassuDeniedError`   | `denied`           | `require`, or `fromKeys` in `require` mode, found a denied row                                     | `verdicts`                            |
| `LamassuApplyError`    | `apply`            | an applier returned something other than one row, or `null`, per row approved, exactly as approved | `resource`                            |
| `LamassuCheckError`    |                    | a check of `lamassu/testing` found the code under test wrong                                       | `failures`                            |

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', createdBy: 'string', title: 'string' },
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    {
        document: $ => ({
            views: { envelope: { allow: [$.rule('author', $.eq($.col('createdBy'), $.subject()))] } },
        }),
    }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const attachments: { id: string; createdBy: string; title: string }[];
// ---cut---
import { LamassuDeniedError } from 'lamassu';

try {
    await gate.require('document', attachments, { views: ['envelope'] });
} catch (error) {
    if (error instanceof LamassuDeniedError) {
        // One verdict per denied row and view, in row order
        console.log(error.verdicts.map(verdict => [verdict.key, verdict.decidedBy, verdict.reasons]));
    }
    throw error;
}
```

## `LamassuError`

The abstract base of every class below, for an `instanceof` check that catches any of them.

## `LamassuPolicyError`

Thrown by `buildPolicy` and `definePolicy` for the first problem found. `kind` is `shape` when the document doesn't match `lamassu/policy.schema.json` (a missing or extra key, a name that isn't one, a lone surrogate in a string, a number literal that isn't a safe integer), and `meaning` when it matches but can't be a policy (a column, fact, view or code rule that doesn't exist, a comparison of values of different types, a relation on a fact type that can't have one, a delegation cycle, writes whose groups don't cover the mutable columns). `path` is a JSON pointer into the document, such as `/resources/document/views/envelope/allow/0/condition/eq`. A key that may not be there is named with the one it was probably meant to be: `may not have "denies" (did you mean "deny"?)`. `buildPolicy` checks the keys of the schema and rules you write the same way, and there the path points into what you wrote, where a row fact is under its name (`/resources/document/facts/share`). The typed builder catches most of these as compile errors first.

## `LamassuUsageError`

A gate or call used other than as documented. `createGate` throws it for a principal that isn't valid (a missing or extra field, a blank `name`, a scope naming a view or op the policy doesn't have), a `now` that isn't a safe integer, a missing audit sink, an option it doesn't take, sources that are an instance of a class, a source for a fact or resource the policy doesn't declare, or a missing source for a fact a deny rule reads. A call throws it for an unknown resource or view, no required view, a view named twice, a `read` without the resource's `load`, a missing `mode` on `fromKeys` or `authorizeMany`, a page's `limit`, `batchSize` or `maxFetches` that isn't a positive integer, an `after` that isn't a position of its types, an order on a column the page can't order by, a cursor `open` throws on (the `cause` is what it threw), `countExact` on a scope the policy doesn't make exact, a blank `reason`, a request field the call or write op doesn't take (named in the message, so a misspelt `optonal` fails rather than dropping the optional views), a delete with `views`, and any call on a spent gate. `createGate`, `describePolicy`, `closeScope` and `memorySources` throw it for anything but a policy from this copy's `buildPolicy` or `definePolicy`; for one from another copy of lamassu (two versions installed, or one bundled twice) the message says so, and `definePolicy(policy.document, { code })` rebuilds it for this copy. The Postgres translator throws it for bindings that don't fit the policy.

A call checks its arguments before reading any row, so a `LamassuUsageError` wins over a `LamassuRowError`.

## `LamassuRowError`

A row you handed to `filter`, `require`, `explain`, `fromCopies` or `unsafeBypass`, or a row a fetcher returned, lacks a column the call needs or holds a value of the wrong type (including a `bigint` or `Date` with no safe value). `resource` and `column` name it. A call needs the key, the columns of the views asked for, and the columns of their rules, whoever the principal is. A row a resource's `load` returns is a loader's, so a bad column there is a `LamassuLoaderError`.

## `LamassuLoaderError`

A loader that broke its contract: it returned something other than a list, left a key unanswered, answered one twice or one it wasn't asked for, or returned a value or row column of the wrong type, or a row whose key isn't the one asked for. Also a fetcher that returned more than `limit` candidates, something other than rows or `{ keys }`, an invalid position, or a key again at a position it had before in the walk, and a `countExact` `count` that returned something other than a non-negative integer. `loader` names the one at fault: `memberWorkspaces`, `document.share`, or `document` for a resource's `load`. The gate fails closed: the call rejects.

## `LamassuCodeRuleError`

A code rule returned something other than a boolean. With the builder's types, that can only come from a cast. `resource` and `rule` name the code rule.

## `LamassuDeniedError`

`require`, or `fromKeys` with `mode: 'require'`, found rows the principal may not see. `verdicts` holds the verdict of every denied row and view, in row order and then view order; a key `fromKeys` found no row for is denied with `decidedBy: { kind: 'not-found' }`. The message names the first three. See [Explain and audit](/packages/lamassu/guides/explain-and-audit).

## `LamassuApplyError`

An applier returned something other than a list with one entry per row approved, each the row as written or `null`, or returned a row whose columns aren't of their types or differ from the row approved. The write may have happened, so roll your transaction back. The gate is spent either way.

## `LamassuCheckError`

From `lamassu/testing`. A check found the data layer and the gate disagree. `failures` lists every disagreement, one line each, and the message lists them all. See [Testing policies](/packages/lamassu/guides/testing).

## Errors from your own code

An error thrown by your own code, from a loader, a fetcher, a cursor seal, a code rule, the audit sink or an applier, fails the call with that error, unchanged, so you can catch your own error types. It isn't wrapped, since the gate didn't find a broken contract; it was told of a failure.

## A failed load stays failed

A load that fails, because the loader threw or broke its contract, fails every key it asked for, for the gate's lifetime: a later call that needs one of those keys fails the same way without asking again. A gate serves one request, so a retry makes a new gate.

## A spent gate

`apply` and `unsafeRawWrite` spend the gate, since a write can change any fact or row it has memoized. Every later call on it, of any kind, throws `LamassuUsageError` before doing anything; calls already in flight finish. Make a new gate for what comes next.

## Outcomes that aren't errors

| Call                            | Returns                                   | When                                                                                                   |
| ------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `read`                          | `{ found: false }`                        | the row doesn't exist, or the principal may not see it: the two look the same                          |
| `filter`, `fromKeys` (`filter`) | `deniedCount`                             | rows were dropped                                                                                      |
| `fromCopies`                    | `denied`, `recheck`                       | a copy is denied, or can't be decided from a copy                                                      |
| `authorize`, `authorizeMany`    | `{ outcome: 'not-found' }`                | the key has no row, or the target view denies it, so a refusal never confirms that a row exists        |
| `authorize`, `authorizeMany`    | `{ outcome: 'forbidden', verdicts }`      | a check denied the write, with every check that did                                                    |
| `authorize`, `authorizeMany`    | `{ outcome: 'invalid', column, message }` | a value the request sent can't be written; `authorizeMany` adds `index`. Report it to whoever sent it. |
| `apply`                         | `{ outcome: 'conflict' }`                 | the applier found a row changed or gone; roll back, and retry on a new gate                            |
| `page`                          | a short or empty page with a `nextCursor` | `maxFetches` ran out before `limit` visible rows                                                       |
