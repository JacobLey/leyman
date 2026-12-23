---
"nx-lifecycle": major
---

The executor and the command fail on a `package.json` script with the name of a stage or hook, as the plugin does, where they used to warn. Nx runs the script instead of the stage. Rename the script and bind it to a hook, or list only the others in `nx.includedScripts` of that `package.json`, so Nx doesn't make it a target. The plugin's error now says that a script is the cause.
