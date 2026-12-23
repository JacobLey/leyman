# Upgrading nx-lifecycle

## 2.0

The changes are in order of how easy each is to miss.

### `nx` and `@nx/devkit` are peer dependencies

They used to be regular dependencies, at the version of Nx that nx-lifecycle was built with. In a workspace on another version, that installed a second Nx, which built the project graph for the plugin. nx-lifecycle now runs with the Nx of your workspace, which can be 22, 23 or 24.

This is for you if the workspace root doesn't list `@nx/devkit`, or uses an older Nx. Add `@nx/devkit` at the version of `nx` (`npm i -D @nx/devkit@<version>`). On Nx 21 or older, npm refuses to install nx-lifecycle 2.0, so stay on 1.x until you upgrade Nx. Run the installed command, with `npx nx-lifecycle` or a script. `pnpx nx-lifecycle` downloads another copy, with an Nx of its own.
