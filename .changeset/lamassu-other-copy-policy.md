---
"lamassu": patch
---

A policy built by another copy of lamassu (two versions installed, or one bundled twice) is still refused, now with a `LamassuUsageError` that says two copies are loaded and that `definePolicy(policy.document, { code })` rebuilds the policy for this copy, rather than only "Expected a policy from buildPolicy or definePolicy".
