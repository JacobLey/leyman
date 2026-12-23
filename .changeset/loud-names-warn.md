---
"nx-lifecycle": minor
---

Warn when a stage depends on a name that is neither a stage nor a target of any project, which Nx runs nothing for. The executor and CLI also warn when a `package.json` script has the name of a stage, as Nx runs the script instead, and no longer call a bound script or a target of another plugin a typo.
