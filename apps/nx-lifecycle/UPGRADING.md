# Upgrading nx-lifecycle

## 2.0

The changes are in order of how easy each is to miss.

### `nx` and `@nx/devkit` are peer dependencies

They used to be regular dependencies, at the version of Nx that nx-lifecycle was built with. In a workspace on another version, that installed a second Nx, which built the project graph for the plugin. nx-lifecycle now runs with the Nx of your workspace, which can be 22, 23 or 24.

This is for you if the workspace root doesn't list `@nx/devkit`, or uses an older Nx. Add `@nx/devkit` at the version of `nx` (`npm i -D @nx/devkit@<version>`). On Nx 21 or older, npm refuses to install nx-lifecycle 2.0, so stay on 1.x until you upgrade Nx. Run the installed command, with `npx nx-lifecycle` or a script. `pnpx nx-lifecycle` downloads another copy, with an Nx of its own.

### A `package.json` script with the name of a stage fails

Nx makes each `package.json` script a target, and one named `build` or `build:run` takes the place of the stage or hook with that name, so nothing bound to it runs in that project. The executor and the command used to warn of it, and now fail. The plugin failed already, and now says that a script is the cause.

This is for you if a project with a `project.json` has such a script. A `prepare` script, which package managers run after an install, is a common one. Rename the script and bind it to a hook. If the name has to stay, list the project's other scripts in `nx.includedScripts` of its `package.json` (`"nx": { "includedScripts": [] }` for none), and Nx doesn't make it a target.
