---
"nx-lifecycle": major
---

A stage that depends on a name that is neither a stage nor a target of any project, such as `biuld`, fails, in the plugin, the executor and the command. It was a warning, which with the Nx daemon only reached the daemon's log, while Nx ran nothing for the name. Correct the name, or remove it from the `dependsOn` of the stage.
