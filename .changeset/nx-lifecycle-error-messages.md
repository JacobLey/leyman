---
"nx-lifecycle": patch
---

The CLI prints a message naming the file and what to change, without a stack trace, for a missing, unparsable or invalid config file, a `--cwd` that doesn't exist, an invalid or unreadable `nx.json` or `project.json`, and stages or bindings that clash. A missing config file was a bare `ENOENT`. `--check` lists every file out of date, rather than only the first. The executor fails with the same messages.
