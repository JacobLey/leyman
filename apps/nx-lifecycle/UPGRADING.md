# Upgrading nx-lifecycle

## 2.0

The changes are in order of how easy each is to miss. Everybody who uses the executor or the command meets the last one, as they only write files when you ask for it.

### A dry run no longer checks in CI

`dryRun: true` (`--dry-run`) without `check` used to check in CI. It now lists the files it would write, and passes.

This is for you if CI relied on it to fail on files that are out of date. Add `check: true` (`--check`).

### `explain --config-file` reads that file

`nx-lifecycle explain my-lib --config-file x.json` used to ignore the file when `nx.json` registers the plugin, even if it didn't exist, and explained the plugin's options. It now explains the file, and fails if there is none.

This is for you if a script passes `--config-file` to `explain` in a workspace that uses the plugin. Leave it out to explain the plugin's options.

### A dependency on a hook, or on a stage that is gone, is no longer deleted

The executor and the command used to remove every `dependsOn` entry on an anchor or hook (`build:_`, `build:run`), and write the ones that bound targets need. That included the ones you wrote. A `serve` target that no hook is bound to, with `"dependsOn": ["build:run"]`, was written as `[]`, and then ran without the build. Such an entry now fails, naming the project and target, whether it is `build:run`, `^build:run` or an object.

An entry on a stage that you rename or remove was deleted in the same way, and fails too.

This is for you if you added an entry on a hook since the files were last written, or have one on a stage that you rename. Entries written before that are already gone, so also look for targets that lost a dependency they need. Depend on a stage instead (`build`, or `^build`), or remove the entry. What nx-lifecycle wrote itself is still replaced when stages and bindings change. A merge can bring back an entry it wrote for older bindings, which now fails too: remove it.

### A stage that depends on an unknown name fails

A `dependsOn` of a stage that names neither a stage nor a target of any project, such as `biuld`, used to be a warning. Nx runs nothing for it, so the stage started too early and still passed. With the Nx daemon running, the warning only reached its log. The plugin, the executor and the command now fail.

This is for you if a stage has such an entry, from a typo or a target that is gone. Correct the name, or remove the entry.

### A binding that no project uses fails

A binding whose target no project has used to be a warning, and is usually a typo that leaves the target out of its stage. The plugin, the executor and the command now fail.

This is for you if your bindings cover targets that no project has yet, or no longer. Remove those bindings, or set `"allowUnusedBindings": true` in the options of the plugin or executor, or in the config file (`--allow-unused-bindings` for the command).

The plugin's `warnUnusedBindings` is gone, and fails. Replace `"warnUnusedBindings": false` with `"allowUnusedBindings": true`, and remove `"warnUnusedBindings": true`.

### A bound target in a project without a `project.json` fails

Only a project with a `project.json` gets stages. In one that has only a `package.json`, the executor and the command used to skip a bound target, such as a `compile` script, so `nx run-many -t build` passed without running it. They now fail, naming the project and target, as the plugin does.

This is for you if you have such a project. Add a `project.json` to it (`{}` is enough) and write the files again. If the target has nothing to do with the lifecycle, rename it, or keep Nx from reading the script, by listing only the others in `nx.includedScripts` of the `package.json`.

### `nx` and `@nx/devkit` are peer dependencies

They used to be regular dependencies, at the version of Nx that nx-lifecycle was built with. In a workspace on another version, that installed a second Nx, which built the project graph for the plugin. nx-lifecycle now runs with the Nx of your workspace, which can be 22, 23 or 24.

This is for you if the workspace root doesn't list `@nx/devkit`, or uses an older Nx. Add `@nx/devkit` at the version of `nx` (`npm i -D @nx/devkit@<version>`). On Nx 21 or older, npm refuses to install nx-lifecycle 2.0, so stay on 1.x until you upgrade Nx. Run the installed command, with `npx nx-lifecycle` or a script. `pnpx nx-lifecycle` downloads another copy, with an Nx of its own.

### A `package.json` script with the name of a stage fails

Nx makes each `package.json` script a target, and one named `build` or `build:run` takes the place of the stage or hook with that name, so nothing bound to it runs in that project. The executor and the command used to warn of it, and now fail. The plugin failed already, and now says that a script is the cause.

This is for you if a project with a `project.json` has such a script. A `prepare` script, which package managers run after an install, is a common one. Rename the script and bind it to a hook. If the name has to stay, list the project's other scripts in `nx.includedScripts` of its `package.json` (`"nx": { "includedScripts": [] }` for none), and Nx doesn't make it a target.

### The command `lifecycle` is gone

The command is only named `nx-lifecycle`. The second name, `lifecycle`, is somebody else's package on npm, and `npx lifecycle` downloads that one in a project where nx-lifecycle isn't installed.

This is for you if a script or target runs `lifecycle` or `nx-lifecycle lifecycle`. Run `nx-lifecycle` with the same flags instead. That goes for `npx` too: `npx lifecycle` now always looks for the other package, so it needs the full name, `npx nx-lifecycle`. A target of yours named `lifecycle` keeps its name.

### The executor and the command only write files when asked to

Checking used to be the default only in CI, and is now the default everywhere, so a target or command that writes files on your machine fails there until it says to write. The plugin is unaffected, since it writes no files.

- With the executor, run it with `--no-check`, or set `"check": false`. `"unsafeCheckInCi": true` in its options, or in the config file, keeps the old default.
- With the command, add `--write`. For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. `--unsafe-check-in-ci` keeps the old default.

In CI, a run that doesn't say keeps checking, and one with `check: false`, `--no-check` or `--no-ci` keeps writing.
