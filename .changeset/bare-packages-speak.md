---
"nx-lifecycle": major
---

The executor and the command fail on a project that has a bound target but no `project.json`, such as one with only a `package.json`, and name both. The plugin already did. The project gets no stages, so `nx run-many -t build` used to pass without running the target. Add a `project.json` (`{}` is enough), and write the files again.
